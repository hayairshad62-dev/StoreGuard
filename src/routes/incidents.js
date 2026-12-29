import crypto from 'node:crypto';
import { authenticate, requireAuth } from '../middleware/auth.js';
import { formatIncident, ingestIncidentDetection } from '../services/incidentService.js';
import { HttpError, readJsonBody, sendJson } from '../utils/http.js';

export function registerIncidentRoutes(router) {
  router.add('GET', '/api/incidents', async (ctx, req, res) => {
    const { user } = requireAuth(ctx, req);
    const rows = ctx.db.prepare(`
      SELECT * FROM incidents
      WHERE store_id = ?
      ORDER BY is_sample ASC, occurred_at DESC
    `).all(user.storeId);

    const reviewStmt = ctx.db.prepare(`
      SELECT * FROM reviews WHERE incident_id = ? ORDER BY reviewed_at DESC LIMIT 1
    `);

    const incidents = rows.map((row) => formatIncident(row, reviewStmt.get(row.id)));
    sendJson(res, 200, { incidents });
  });

  router.add('GET', '/api/incidents/:id', async (ctx, req, res, params) => {
    const { user } = requireAuth(ctx, req);
    const row = ctx.db.prepare('SELECT * FROM incidents WHERE id = ? AND store_id = ?')
      .get(params.id, user.storeId);
    if (!row) {
      throw new HttpError(404, 'Incident not found.');
    }

    const reviews = ctx.db.prepare(`
      SELECT * FROM reviews WHERE incident_id = ? ORDER BY reviewed_at DESC
    `).all(row.id);

    sendJson(res, 200, {
      incident: formatIncident(row, reviews[0] || null),
      reviews: reviews.map((r) => ({
        id: r.id,
        reviewerUserId: r.reviewer_user_id,
        reviewerName: r.reviewer_name,
        status: r.status,
        notes: r.notes,
        reviewedAt: r.reviewed_at
      }))
    });
  });

  router.add('POST', '/api/incidents/:id/review', async (ctx, req, res, params) => {
    const { user } = requireAuth(ctx, req);
    const body = await readJsonBody(req);
    const notes = String(body.notes || '').trim().slice(0, 1000);

    const row = ctx.db.prepare('SELECT * FROM incidents WHERE id = ? AND store_id = ?')
      .get(params.id, user.storeId);
    if (!row) {
      throw new HttpError(404, 'Incident not found.');
    }

    const now = new Date().toISOString();
    const reviewId = `rev_${crypto.randomUUID()}`;

    ctx.db.exec('BEGIN');
    try {
      ctx.db.prepare("UPDATE incidents SET status = 'reviewed' WHERE id = ?").run(row.id);
      ctx.db.prepare(`
        INSERT INTO reviews (id, incident_id, store_id, reviewer_user_id, reviewer_name, status, notes, reviewed_at)
        VALUES (?, ?, ?, ?, ?, 'reviewed', ?, ?)
      `).run(reviewId, row.id, user.storeId, user.id, user.name, notes, now);
      ctx.db.exec('COMMIT');
    } catch (err) {
      ctx.db.exec('ROLLBACK');
      throw err;
    }

    const updated = ctx.db.prepare('SELECT * FROM incidents WHERE id = ?').get(row.id);
    const latestReview = ctx.db.prepare('SELECT * FROM reviews WHERE id = ?').get(reviewId);
    const formatted = formatIncident(updated, latestReview);

    ctx.eventBus?.publish(user.storeId, 'incident:reviewed', { incident: formatted });
    ctx.firebase?.syncIncident?.(formatted).catch(() => {});

    sendJson(res, 200, {
      incident: formatted,
      message: updated.is_sample
        ? 'Sample incident marked as reviewed.'
        : 'Incident marked as reviewed.'
    });
  });

  /**
   * AI / Video-processing pipeline ingestion endpoint.
   * Accepts predictions from a Python OpenCV + CNN-LSTM worker (via X-Pipeline-Key)
   * or from an authenticated store owner for integration testing.
   */
  router.add('POST', '/api/pipeline/incidents', async (ctx, req, res) => {
    const body = await readJsonBody(req);
    const pipelineHeader = String(req.headers['x-pipeline-key'] || '').trim();
    let store = null;

    if (pipelineHeader) {
      store = ctx.db.prepare('SELECT * FROM stores WHERE pipeline_key = ?').get(pipelineHeader);
      if (!store && ctx.config.pipelineKey && pipelineHeader === ctx.config.pipelineKey && body.storeId) {
        store = ctx.db.prepare('SELECT * FROM stores WHERE id = ?').get(String(body.storeId));
      }
      if (!store) {
        throw new HttpError(401, 'Invalid pipeline key.');
      }
    } else {
      const auth = authenticate(ctx, req);
      if (!auth || auth.user.role !== 'owner') {
        throw new HttpError(401, 'Valid X-Pipeline-Key header or store owner session is required.');
      }
      store = ctx.db.prepare('SELECT * FROM stores WHERE id = ?').get(auth.user.storeId);
    }

    const result = ingestIncidentDetection(ctx, store, body);
    if (!result.created) {
      sendJson(res, 200, result);
      return;
    }
    sendJson(res, 201, result);
  });

  router.add('GET', '/api/notifications', async (ctx, req, res) => {
    const { user } = requireAuth(ctx, req);
    const rows = ctx.db.prepare(`
      SELECT
        n.*,
        i.snapshot_filename,
        i.clip_filename,
        i.activity_label,
        i.confidence_score,
        i.camera_name,
        i.camera_location
      FROM notifications n
      LEFT JOIN incidents i ON i.id = n.incident_id
      WHERE n.user_id = ? AND n.store_id = ?
      ORDER BY n.created_at DESC LIMIT 50
    `).all(user.id, user.storeId);

    sendJson(res, 200, {
      unreadCount: rows.filter((r) => !r.is_read).length,
      notifications: rows.map((r) => ({
        id: r.id,
        incidentId: r.incident_id,
        title: r.title,
        message: r.message,
        activityLabel: r.activity_label || '',
        confidenceScore: r.confidence_score ?? null,
        cameraName: r.camera_name || '',
        cameraLocation: r.camera_location || '',
        snapshotUrl: r.snapshot_filename ? `/api/evidence/${encodeURIComponent(r.snapshot_filename)}` : null,
        clipUrl: r.clip_filename ? `/api/evidence/${encodeURIComponent(r.clip_filename)}` : null,
        isRead: Boolean(r.is_read),
        createdAt: r.created_at
      }))
    });
  });

  router.add('POST', '/api/notifications/read-all', async (ctx, req, res) => {
    const { user } = requireAuth(ctx, req);
    ctx.db.prepare('UPDATE notifications SET is_read = 1 WHERE user_id = ?').run(user.id);
    sendJson(res, 200, { message: 'All notifications marked as read.' });
  });

  router.add('POST', '/api/notifications/fcm-token', async (ctx, req, res) => {
    const { user } = requireAuth(ctx, req);
    const body = await readJsonBody(req);
    const token = String(body.token || '').trim();
    if (!token || token.length < 16) {
      throw new HttpError(400, 'Valid FCM registration token is required.');
    }
    const now = new Date().toISOString();
    const userAgent = String(req.headers['user-agent'] || '').slice(0, 200);
    ctx.db.prepare(`
      INSERT INTO fcm_tokens (id, user_id, store_id, token, user_agent, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(token) DO UPDATE SET
        user_id = excluded.user_id,
        store_id = excluded.store_id,
        user_agent = excluded.user_agent,
        updated_at = excluded.updated_at
    `).run(`fcm_${crypto.randomUUID()}`, user.id, user.storeId, token, userAgent, now, now);
    sendJson(res, 200, { saved: true, message: 'Push notification token registered.' });
  });

  router.add('DELETE', '/api/notifications/fcm-token', async (ctx, req, res) => {
    const { user } = requireAuth(ctx, req);
    const body = await readJsonBody(req);
    const token = String(body.token || '').trim();
    if (token) {
      ctx.db.prepare('DELETE FROM fcm_tokens WHERE token = ? AND user_id = ?').run(token, user.id);
    }
    sendJson(res, 200, { removed: true });
  });
}
