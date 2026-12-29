import { requireAuth, requireOwner } from '../middleware/auth.js';
import { HttpError, readJsonBody, sendJson } from '../utils/http.js';

export function registerStoreRoutes(router) {
  router.add('GET', '/api/store', async (ctx, req, res) => {
    const { user } = requireAuth(ctx, req);
    const store = ctx.db.prepare('SELECT * FROM stores WHERE id = ?').get(user.storeId);
    if (!store) {
      throw new HttpError(404, 'Store not found.');
    }

    const cameraCount = ctx.db.prepare('SELECT COUNT(*) AS count FROM cameras WHERE store_id = ?')
      .get(user.storeId).count;
    const connectedCameras = ctx.db.prepare(
      "SELECT COUNT(*) AS count FROM cameras WHERE store_id = ? AND status = 'connected'"
    ).get(user.storeId).count;
    const pendingIncidents = ctx.db.prepare(
      "SELECT COUNT(*) AS count FROM incidents WHERE store_id = ? AND status = 'pending' AND is_sample = 0"
    ).get(user.storeId).count;
    const reviewedIncidents = ctx.db.prepare(
      "SELECT COUNT(*) AS count FROM incidents WHERE store_id = ? AND status = 'reviewed' AND is_sample = 0"
    ).get(user.storeId).count;
    const samplePending = ctx.db.prepare(
      "SELECT COUNT(*) AS count FROM incidents WHERE store_id = ? AND status = 'pending' AND is_sample = 1"
    ).get(user.storeId).count;

    const payload = {
      store: {
        id: store.id,
        name: store.name,
        phone: store.phone,
        address: store.address,
        ownerId: store.owner_id,
        updatedAt: store.updated_at
      },
      summary: {
        cameraCount,
        connectedCameras,
        pendingIncidents,
        reviewedIncidents,
        samplePending
      }
    };

    if (user.role === 'owner') {
      payload.store.pipelineKey = store.pipeline_key;
    }

    sendJson(res, 200, payload);
  });

  router.add('PUT', '/api/store', async (ctx, req, res) => {
    const { user } = requireAuth(ctx, req);
    requireOwner(user);

    const body = await readJsonBody(req);
    const name = String(body.name || '').trim();
    const phone = String(body.phone || '').trim();
    const address = String(body.address || '').trim();

    if (!name) {
      throw new HttpError(400, 'Store name is required.');
    }

    const now = new Date().toISOString();
    ctx.db.prepare(`
      UPDATE stores SET name = ?, phone = ?, address = ?, updated_at = ?
      WHERE id = ?
    `).run(name, phone, address, now, user.storeId);

    const store = ctx.db.prepare('SELECT * FROM stores WHERE id = ?').get(user.storeId);
    const formatted = {
      id: store.id,
      name: store.name,
      phone: store.phone,
      address: store.address,
      ownerId: store.owner_id,
      updatedAt: store.updated_at
    };
    ctx.firebase?.syncStore?.(formatted).catch(() => {});
    sendJson(res, 200, {
      store: formatted,
      message: 'Store details saved.'
    });
  });
}
