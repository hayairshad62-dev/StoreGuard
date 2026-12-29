import crypto from 'node:crypto';
import { authenticate, requireAuth, requireOwner } from '../middleware/auth.js';
import { decryptSecret, encryptSecret } from '../utils/crypto.js';
import { HttpError, readJsonBody, sendJson } from '../utils/http.js';
import { testCameraConnection } from '../utils/network.js';
import { discoverOnvifCameras, sendOnvifPtzCommand } from '../utils/onvif.js';
import { fetchCameraSnapshot, normalizeStreamPath, streamCameraMjpeg } from '../utils/stream.js';

function sanitizeCamera(row) {
  return {
    id: row.id,
    storeId: row.store_id,
    name: row.name,
    location: row.location,
    ipAddress: row.ip_address,
    port: row.port,
    username: row.username,
    protocol: row.protocol,
    streamPath: row.stream_path || '/',
    status: row.status,
    lastCheckedAt: row.last_checked_at || null,
    lastCheckMessage: row.last_check_message || '',
    createdAt: row.created_at
  };
}

export function decodeImageBase64(dataInput) {
  if (!dataInput || typeof dataInput !== 'string') {
    throw new HttpError(400, 'snapshotBase64 image data is required.');
  }
  let contentType = 'image/jpeg';
  let base64Body = dataInput.trim();
  const match = /^data:(image\/(?:png|jpeg|jpg|webp|svg\+xml));base64,(.+)$/i.exec(base64Body);
  if (match) {
    contentType = match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase();
    base64Body = match[2];
  }
  const buffer = Buffer.from(base64Body, 'base64');
  if (!buffer.length || buffer.length > 3 * 1024 * 1024) {
    throw new HttpError(400, 'Image must be valid base64 under 3MB.');
  }
  return { buffer, contentType };
}

function authorizeCameraStream(ctx, req, cameraId) {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const streamToken = url.searchParams.get('st');
  if (streamToken && ctx.streamTokens) {
    const now = Date.now();
    for (const [k, v] of ctx.streamTokens.entries()) {
      if (v.expiresAt < now) ctx.streamTokens.delete(k);
    }
    const entry = ctx.streamTokens.get(streamToken);
    if (entry && entry.cameraId === cameraId && entry.expiresAt >= now) {
      return { storeId: entry.storeId };
    }
    throw new HttpError(401, 'Invalid or expired stream token.');
  }
  const auth = authenticate(ctx, req);
  if (!auth) {
    throw new HttpError(401, 'Authentication required.');
  }
  return { storeId: auth.user.storeId };
}

export function registerCameraRoutes(router) {
  router.add('GET', '/api/cameras', async (ctx, req, res) => {
    const { user } = requireAuth(ctx, req);
    const rows = ctx.db.prepare(
      'SELECT * FROM cameras WHERE store_id = ? ORDER BY created_at DESC'
    ).all(user.storeId);
    sendJson(res, 200, { cameras: rows.map(sanitizeCamera) });
  });

  router.add('POST', '/api/cameras', async (ctx, req, res) => {
    const { user } = requireAuth(ctx, req);
    const body = await readJsonBody(req);

    const name = String(body.name || '').trim();
    const location = String(body.location || '').trim();
    const protocol = String(body.protocol || 'RTSP').toUpperCase();
    const isWebcam = protocol === 'WEBCAM';
    const ipAddress = isWebcam ? 'device' : String(body.ipAddress || body.ip || '').trim();
    const port = isWebcam ? 0 : Number(body.port);
    const username = isWebcam ? 'webcam' : String(body.username || '').trim();
    const password = isWebcam ? 'webcam-local-device' : String(body.password || '');
    const streamPath = isWebcam ? '/' : normalizeStreamPath(body.streamPath || '/');

    if (!['RTSP', 'HTTP', 'HTTPS', 'WEBCAM'].includes(protocol)) {
      throw new HttpError(400, 'Protocol must be RTSP, HTTP, HTTPS, or WEBCAM.');
    }
    if (!name || !location || (!isWebcam && (!ipAddress || !username || !password))) {
      throw new HttpError(400, 'Please complete all camera details.');
    }
    if (!isWebcam && (!Number.isInteger(port) || port < 1 || port > 65535)) {
      throw new HttpError(400, 'Port must be a number between 1 and 65535.');
    }

    const encryptedPassword = encryptSecret(password, ctx.config.encryptionKey);
    const probe = isWebcam
      ? { status: 'connected', reachable: true, message: 'Device webcam configured. Open Live view to stream.' }
      : body.skipProbe
        ? { status: 'configured', message: 'Camera credentials encrypted and saved; connection probe pending.' }
        : await testCameraConnection({ ipAddress, port, protocol }, 1500);

    const id = `cam_${crypto.randomUUID()}`;
    const now = new Date().toISOString();

    ctx.db.prepare(`
      INSERT INTO cameras (
        id, store_id, name, location, ip_address, port, username,
        encrypted_password, protocol, stream_path, status, last_checked_at, last_check_message,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      user.storeId,
      name,
      location,
      ipAddress,
      port,
      username,
      encryptedPassword,
      protocol,
      streamPath,
      probe.status,
      body.skipProbe && !isWebcam ? null : now,
      probe.message,
      now,
      now
    );

    const created = ctx.db.prepare('SELECT * FROM cameras WHERE id = ?').get(id);
    const sanitized = sanitizeCamera(created);
    ctx.firebase?.syncCamera?.(sanitized).catch(() => {});
    sendJson(res, 201, {
      camera: sanitized,
      probe,
      message: isWebcam
        ? 'Device webcam added. Open Live view to start streaming.'
        : probe.status === 'connected'
          ? 'Camera connected and credentials stored securely.'
          : 'Camera saved securely; connection unreachable from backend.'
    });
  });

  router.add('POST', '/api/cameras/discover', async (ctx, req, res) => {
    const { user } = requireAuth(ctx, req);
    requireOwner(user);
    const body = await readJsonBody(req);
    const timeoutMs = Math.min(4000, Math.max(500, Number(body.timeoutMs || 1600)));
    const discovered = ctx.config.onvifDiscoverOverride
      ? await ctx.config.onvifDiscoverOverride(timeoutMs)
      : await discoverOnvifCameras(timeoutMs);
    sendJson(res, 200, { cameras: discovered });
  });

  router.add('POST', '/api/cameras/:id/test', async (ctx, req, res, params) => {
    const { user } = requireAuth(ctx, req);
    const cam = ctx.db.prepare('SELECT * FROM cameras WHERE id = ? AND store_id = ?')
      .get(params.id, user.storeId);
    if (!cam) {
      throw new HttpError(404, 'Camera not found.');
    }

    const probe = cam.protocol === 'WEBCAM'
      ? { status: 'connected', reachable: true, message: 'Device webcam ready. Open Live view to stream.' }
      : await testCameraConnection({
          ipAddress: cam.ip_address,
          port: cam.port,
          protocol: cam.protocol
        }, 1800);

    const now = new Date().toISOString();
    ctx.db.prepare(`
      UPDATE cameras
      SET status = ?, last_checked_at = ?, last_check_message = ?, updated_at = ?
      WHERE id = ?
    `).run(probe.status, now, probe.message, now, cam.id);

    const updated = ctx.db.prepare('SELECT * FROM cameras WHERE id = ?').get(cam.id);
    const sanitized = sanitizeCamera(updated);
    ctx.firebase?.syncCamera?.(sanitized).catch(() => {});
    sendJson(res, 200, { camera: sanitized, probe });
  });

  router.add('POST', '/api/cameras/:id/ptz', async (ctx, req, res, params) => {
    const { user } = requireAuth(ctx, req);
    const cam = ctx.db.prepare('SELECT * FROM cameras WHERE id = ? AND store_id = ?')
      .get(params.id, user.storeId);
    if (!cam) {
      throw new HttpError(404, 'Camera not found.');
    }
    if (cam.protocol === 'WEBCAM') {
      throw new HttpError(400, 'PTZ controls are only supported for ONVIF IP cameras.');
    }
    const body = await readJsonBody(req);
    const action = String(body.action || '').trim();
    if (!['left', 'right', 'up', 'down', 'zoomIn', 'zoomOut', 'stop'].includes(action)) {
      throw new HttpError(400, 'PTZ action must be left, right, up, down, zoomIn, zoomOut, or stop.');
    }
    const password = decryptSecret(cam.encrypted_password, ctx.config.encryptionKey);
    try {
      const result = ctx.config.onvifPtzOverride
        ? await ctx.config.onvifPtzOverride({ cam, action, password, onvifPort: body.onvifPort })
        : await sendOnvifPtzCommand({
            ipAddress: cam.ip_address,
            port: body.onvifPort || cam.port,
            username: cam.username,
            password,
            action
          });
      sendJson(res, 200, { ...result, message: `PTZ ${action} sent.` });
    } catch (err) {
      throw new HttpError(502, `ONVIF PTZ failed: ${err.message}`);
    }
  });

  router.add('POST', '/api/cameras/:id/stream-token', async (ctx, req, res, params) => {
    const { user } = requireAuth(ctx, req);
    const cam = ctx.db.prepare('SELECT id, store_id FROM cameras WHERE id = ? AND store_id = ?')
      .get(params.id, user.storeId);
    if (!cam) {
      throw new HttpError(404, 'Camera not found.');
    }
    const token = crypto.randomBytes(24).toString('hex');
    ctx.streamTokens.set(token, {
      cameraId: cam.id,
      storeId: cam.store_id,
      expiresAt: Date.now() + 5 * 60 * 1000
    });
    sendJson(res, 200, { streamToken: token });
  });

  router.add('GET', '/api/cameras/:id/snapshot', async (ctx, req, res, params) => {
    const { user } = requireAuth(ctx, req);
    const cam = ctx.db.prepare('SELECT * FROM cameras WHERE id = ? AND store_id = ?')
      .get(params.id, user.storeId);
    if (!cam) {
      throw new HttpError(404, 'Camera not found.');
    }
    const { buffer, contentType } = await fetchCameraSnapshot(ctx, cam);
    res.writeHead(200, {
      'Content-Type': contentType || 'image/jpeg',
      'Cache-Control': 'no-store'
    });
    res.end(buffer);
  });

  router.add('GET', '/api/cameras/:id/stream', async (ctx, req, res, params) => {
    const { storeId } = authorizeCameraStream(ctx, req, params.id);
    const cam = ctx.db.prepare('SELECT * FROM cameras WHERE id = ? AND store_id = ?')
      .get(params.id, storeId);
    if (!cam) {
      throw new HttpError(404, 'Camera not found.');
    }
    await streamCameraMjpeg(ctx, cam, req, res);
  });

  router.add('POST', '/api/cameras/:id/frame', async (ctx, req, res, params) => {
    const { user } = requireAuth(ctx, req);
    const cam = ctx.db.prepare('SELECT * FROM cameras WHERE id = ? AND store_id = ?')
      .get(params.id, user.storeId);
    if (!cam) {
      throw new HttpError(404, 'Camera not found.');
    }
    const body = await readJsonBody(req);
    const { buffer, contentType } = decodeImageBase64(body.snapshotBase64);
    const updatedAt = Date.now();
    ctx.liveFrames.set(cam.id, { buffer, contentType, updatedAt });
    if (cam.status !== 'connected') {
      const now = new Date().toISOString();
      ctx.db.prepare(`
        UPDATE cameras
        SET status = 'connected', last_checked_at = ?, last_check_message = ?, updated_at = ?
        WHERE id = ?
      `).run(now, 'Live frame received from device camera.', now, cam.id);
    }
    sendJson(res, 200, { ok: true, updatedAt });
  });

  router.add('DELETE', '/api/cameras/:id', async (ctx, req, res, params) => {
    const { user } = requireAuth(ctx, req);
    requireOwner(user);
    const info = ctx.db.prepare('DELETE FROM cameras WHERE id = ? AND store_id = ?')
      .run(params.id, user.storeId);
    if (!info.changes) {
      throw new HttpError(404, 'Camera not found.');
    }
    ctx.firebase?.deleteCamera?.(user.storeId, params.id).catch(() => {});
    sendJson(res, 200, { message: 'Camera removed.' });
  });

  router.add('GET', '/api/settings/camera', async (ctx, req, res) => {
    const { user } = requireAuth(ctx, req);
    const row = ctx.db.prepare('SELECT * FROM camera_settings WHERE store_id = ?').get(user.storeId);
    sendJson(res, 200, {
      canEdit: user.role === 'owner',
      settings: row
        ? {
            detectionEnabled: Boolean(row.detection_enabled),
            videoQuality: row.video_quality,
            confidenceThreshold: row.confidence_threshold,
            storageRetentionDays: row.storage_retention_days
          }
        : {
            detectionEnabled: true,
            videoQuality: 'Auto',
            confidenceThreshold: 0.7,
            storageRetentionDays: 30
          }
    });
  });

  router.add('PUT', '/api/settings/camera', async (ctx, req, res) => {
    const { user } = requireAuth(ctx, req);
    requireOwner(user);
    const body = await readJsonBody(req);

    const detectionEnabled = body.detectionEnabled !== undefined ? Boolean(body.detectionEnabled) : true;
    const videoQuality = ['Auto', 'High', 'Medium', 'Low'].includes(body.videoQuality)
      ? body.videoQuality
      : 'Auto';
    const threshold = body.confidenceThreshold !== undefined ? Number(body.confidenceThreshold) : 0.7;
    const retention = body.storageRetentionDays !== undefined ? Number(body.storageRetentionDays) : 30;

    if (Number.isNaN(threshold) || threshold < 0.1 || threshold > 0.99) {
      throw new HttpError(400, 'Confidence threshold must be between 0.10 and 0.99.');
    }
    if (!Number.isInteger(retention) || retention < 1 || retention > 365) {
      throw new HttpError(400, 'Storage retention must be between 1 and 365 days.');
    }

    const now = new Date().toISOString();
    ctx.db.prepare(`
      INSERT INTO camera_settings (
        store_id, detection_enabled, video_quality, confidence_threshold, storage_retention_days, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(store_id) DO UPDATE SET
        detection_enabled = excluded.detection_enabled,
        video_quality = excluded.video_quality,
        confidence_threshold = excluded.confidence_threshold,
        storage_retention_days = excluded.storage_retention_days,
        updated_at = excluded.updated_at
    `).run(user.storeId, detectionEnabled ? 1 : 0, videoQuality, threshold, retention, now);

    sendJson(res, 200, {
      settings: {
        detectionEnabled,
        videoQuality,
        confidenceThreshold: threshold,
        storageRetentionDays: retention
      },
      message: 'Camera settings saved.'
    });
  });
}
