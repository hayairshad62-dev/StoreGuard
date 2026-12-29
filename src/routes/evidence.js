import fs from 'node:fs';
import path from 'node:path';
import { requireAuth } from '../middleware/auth.js';
import { HttpError } from '../utils/http.js';

const MIME_BY_EXT = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4'
};

export function registerEvidenceRoutes(router) {
  router.add('GET', '/api/evidence/:filename', async (ctx, req, res, params) => {
    const { user } = requireAuth(ctx, req);
    const safeName = path.basename(String(params.filename || ''));
    if (!safeName || safeName !== params.filename) {
      throw new HttpError(400, 'Invalid evidence filename.');
    }

    const row = ctx.db.prepare(`
      SELECT id FROM incidents
      WHERE store_id = ? AND (snapshot_filename = ? OR clip_filename = ?)
    `).get(user.storeId, safeName, safeName);

    if (!row) {
      throw new HttpError(404, 'Evidence file not found.');
    }

    const fullPath = path.join(ctx.config.evidenceDir, safeName);
    if (!fs.existsSync(fullPath)) {
      throw new HttpError(404, 'Evidence file is missing from storage.');
    }

    const ext = path.extname(safeName).toLowerCase();
    const contentType = MIME_BY_EXT[ext] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': 'private, max-age=300'
    });
    fs.createReadStream(fullPath).pipe(res);
  });
}
