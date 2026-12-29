import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { initDatabase } from './db/database.js';
import { createConfig } from './config.js';
import { HttpError, readJsonBody, sendJson } from './utils/http.js';
import { authenticate, requireAuth, requireOwner } from './middleware/auth.js';
import { createLoginLockout, createRateLimiter } from './middleware/rateLimit.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerAccountRoutes } from './routes/account.js';
import { registerStoreRoutes } from './routes/store.js';
import { registerStaffRoutes } from './routes/staff.js';
import { registerCameraRoutes } from './routes/cameras.js';
import { registerIncidentRoutes } from './routes/incidents.js';
import { registerEvidenceRoutes } from './routes/evidence.js';
import { registerWorkerRoutes } from './routes/worker.js';
import { createAiWorker } from './services/aiWorker.js';
import { createEventBus } from './services/eventBus.js';
import { createFirebaseService } from './services/firebase.js';
import { createMailerService } from './services/mailer.js';
import { createSmsService } from './services/sms.js';

const STATIC_MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon'
};

class Router {
  constructor() {
    this.routes = [];
  }

  add(method, pattern, handler) {
    const parts = pattern.split('/').filter(Boolean);
    this.routes.push({ method, parts, handler });
  }

  match(method, pathname) {
    const incoming = pathname.split('/').filter(Boolean);
    for (const route of this.routes) {
      if (route.method !== method) continue;
      if (route.parts.length !== incoming.length) continue;
      const params = {};
      let ok = true;
      for (let i = 0; i < route.parts.length; i++) {
        const expected = route.parts[i];
        const actual = incoming[i];
        if (expected.startsWith(':')) {
          params[expected.slice(1)] = decodeURIComponent(actual);
        } else if (expected !== actual) {
          ok = false;
          break;
        }
      }
      if (ok) return { handler: route.handler, params };
    }
    return null;
  }
}

export function createApp(configOverrides = {}) {
  const config = createConfig(configOverrides);
  const db = initDatabase(config.dbPath);
  const ctx = {
    config,
    db,
    liveFrames: new Map(),
    streamTokens: new Map(),
    eventTokens: new Map(),
    worker: null,
    eventBus: createEventBus(),
    rateLimiter: createRateLimiter({ windowMs: 60_000, max: config.authRateLimitMax }),
    loginLockout: createLoginLockout({ maxFailures: config.loginLockoutMax, lockMs: 15 * 60_000 }),
    firebase: createFirebaseService(config),
    mailer: createMailerService(config),
    sms: createSmsService(config)
  };
  ctx.worker = createAiWorker(ctx);

  const router = new Router();
  router.add('GET', '/api/health', async (_ctx, _req, res) => {
    sendJson(res, 200, {
      status: 'ok',
      service: 'StoreGuard AI Backend',
      timestamp: new Date().toISOString()
    });
  });

  router.add('POST', '/api/events/token', async (c, req, res) => {
    const { user } = requireAuth(c, req);
    const token = crypto.randomBytes(24).toString('hex');
    c.eventTokens.set(token, {
      userId: user.id,
      storeId: user.storeId,
      expiresAt: Date.now() + 5 * 60 * 1000
    });
    sendJson(res, 200, { eventToken: token });
  });

  router.add('GET', '/api/events', async (c, req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const et = url.searchParams.get('et');
    let userId;
    let storeId;
    if (et) {
      const now = Date.now();
      for (const [k, v] of c.eventTokens.entries()) {
        if (v.expiresAt < now) c.eventTokens.delete(k);
      }
      const entry = c.eventTokens.get(et);
      if (!entry || entry.expiresAt < now) {
        throw new HttpError(401, 'Invalid or expired event stream token.');
      }
      userId = entry.userId;
      storeId = entry.storeId;
    } else {
      const auth = authenticate(c, req);
      if (!auth) throw new HttpError(401, 'Authentication required.');
      userId = auth.user.id;
      storeId = auth.user.storeId;
    }
    c.eventBus.subscribe(storeId, userId, req, res);
  });

  registerAuthRoutes(router);
  registerAccountRoutes(router);
  registerStoreRoutes(router);
  registerStaffRoutes(router);
  registerCameraRoutes(router);
  registerIncidentRoutes(router);
  registerEvidenceRoutes(router);
  registerWorkerRoutes(router);

  function serveStatic(reqPath, res) {
    const cleanPath = reqPath === '/' ? '/index.html' : reqPath;
    const resolved = path.resolve(config.publicDir, '.' + cleanPath);
    if (!resolved.startsWith(config.publicDir)) {
      res.writeHead(403);
      res.end('Forbidden');
      return true;
    }
    if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
      return false;
    }
    const ext = path.extname(resolved).toLowerCase();
    const mime = STATIC_MIME[ext] || 'application/octet-stream';
    const headers = {
      'Content-Type': mime,
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY'
    };
    if (path.basename(resolved) === 'firebase-messaging-sw.js') {
      headers['Service-Worker-Allowed'] = '/';
      headers['Cache-Control'] = 'no-cache';
    }
    res.writeHead(200, headers);
    fs.createReadStream(resolved).pipe(res);
    return true;
  }

  async function handleRequest(req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=()');

    const origin = req.headers.origin;
    let allowedAppOrigin = '';
    if (config.appBaseUrl) {
      try {
        allowedAppOrigin = new URL(config.appBaseUrl).origin;
      } catch {
        allowedAppOrigin = '';
      }
    }
    let isSameHostOrigin = false;
    if (origin && req.headers.host) {
      try {
        isSameHostOrigin = new URL(origin).host === req.headers.host;
      } catch {
        isSameHostOrigin = false;
      }
    }
    if (
      origin &&
      (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin) ||
        isSameHostOrigin ||
        (allowedAppOrigin && origin === allowedAppOrigin))
    ) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Pipeline-Key');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
      res.setHeader('Vary', 'Origin');
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;

    if (pathname.startsWith('/api/')) {
      const matched = router.match(req.method, pathname);
      if (!matched) {
        sendJson(res, 404, { error: 'API endpoint not found.' });
        return;
      }
      try {
        await matched.handler(ctx, req, res, matched.params);
      } catch (err) {
        if (err instanceof HttpError) {
          sendJson(res, err.status, { error: err.message, ...(err.details ? { details: err.details } : {}) });
        } else {
          console.error('[StoreGuard Error]', err);
          sendJson(res, 500, { error: 'Internal server error.' });
        }
      }
      return;
    }

    if (req.method === 'GET' || req.method === 'HEAD') {
      if (serveStatic(pathname, res)) return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  }

  return {
    config,
    db,
    worker: ctx.worker,
    eventBus: ctx.eventBus,
    firebase: ctx.firebase,
    mailer: ctx.mailer,
    sms: ctx.sms,
    handleRequest,
    close() {
      ctx.eventBus.closeAll();
      ctx.worker.stopAll();
      db.close();
    }
  };
}
