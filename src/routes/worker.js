import { requireAuth, requireOwner } from '../middleware/auth.js';
import { readBinaryBody, readJsonBody, sendJson } from '../utils/http.js';

export function registerWorkerRoutes(router) {
  router.add('GET', '/api/worker/status', async (ctx, req, res) => {
    const { user } = requireAuth(ctx, req);
    sendJson(res, 200, { worker: ctx.worker.getStatus(user.storeId) });
  });

  router.add('POST', '/api/worker/start', async (ctx, req, res) => {
    const { user } = requireAuth(ctx, req);
    requireOwner(user);
    const body = await readJsonBody(req);
    const worker = ctx.worker.startStore(user.storeId, {
      intervalMs: body.intervalMs,
      cooldownMs: body.cooldownMs,
      mode: body.mode
    });
    sendJson(res, 200, { worker, message: `AI detection worker started (${worker.mode.toUpperCase()}).` });
  });

  router.add('POST', '/api/worker/mode', async (ctx, req, res) => {
    const { user } = requireAuth(ctx, req);
    requireOwner(user);
    const body = await readJsonBody(req);
    const worker = ctx.worker.setMode(user.storeId, body.mode);
    sendJson(res, 200, { worker, message: `AI detection mode set to ${worker.mode.toUpperCase()}.` });
  });

  router.add('POST', '/api/worker/stop', async (ctx, req, res) => {
    const { user } = requireAuth(ctx, req);
    requireOwner(user);
    const worker = ctx.worker.stopStore(user.storeId);
    sendJson(res, 200, { worker, message: 'AI detection worker stopped.' });
  });

  router.add('POST', '/api/worker/analyze-frame', async (ctx, req, res) => {
    const { user } = requireAuth(ctx, req);
    const body = await readJsonBody(req);
    const result = await ctx.worker.analyzeFrame(user.storeId, body);
    sendJson(res, result.created ? 201 : 200, result);
  });

  router.add('POST', '/api/worker/test-video', async (ctx, req, res) => {
    const { user } = requireAuth(ctx, req);
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const filename = url.searchParams.get('filename') || 'test-clip.mp4';
    const createIncident = url.searchParams.get('createIncident') !== '0';
    const buffer = await readBinaryBody(req, 50 * 1024 * 1024);
    const result = await ctx.worker.testUploadedVideo(user.storeId, {
      buffer,
      filename,
      createIncident
    });
    sendJson(res, result.incident ? 201 : 200, result);
  });
}
