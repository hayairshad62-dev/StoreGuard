import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { HttpError } from '../utils/http.js';

export function formatIncident(row, latestReview = null) {
  return {
    id: row.id,
    storeId: row.store_id,
    cameraId: row.camera_id || null,
    cameraName: row.camera_name,
    cameraLocation: row.camera_location,
    occurredAt: row.occurred_at,
    activityLabel: row.activity_label,
    confidenceScore: row.confidence_score,
    status: row.status,
    isSample: Boolean(row.is_sample),
    snapshotUrl: row.snapshot_filename ? `/api/evidence/${encodeURIComponent(row.snapshot_filename)}` : null,
    clipUrl: row.clip_filename ? `/api/evidence/${encodeURIComponent(row.clip_filename)}` : null,
    createdAt: row.created_at,
    latestReview: latestReview
      ? {
          id: latestReview.id,
          reviewerName: latestReview.reviewer_name,
          status: latestReview.status,
          notes: latestReview.notes,
          reviewedAt: latestReview.reviewed_at
        }
      : null
  };
}

export function extFromContentType(contentType = '') {
  const lower = String(contentType).toLowerCase();
  if (lower.includes('png')) return 'png';
  if (lower.includes('webp')) return 'webp';
  if (lower.includes('svg')) return 'svg';
  return 'jpg';
}

export function saveSnapshotBuffer(buffer, contentType, evidenceDir) {
  if (!buffer || !buffer.length) return null;
  if (buffer.length > 3 * 1024 * 1024) {
    throw new HttpError(400, 'Snapshot must be under 3MB.');
  }
  const ext = extFromContentType(contentType);
  const filename = `snap_${crypto.randomUUID()}.${ext}`;
  fs.writeFileSync(path.join(evidenceDir, filename), buffer);
  return filename;
}

export function saveBase64Snapshot(dataInput, evidenceDir) {
  if (!dataInput || typeof dataInput !== 'string') return null;
  let ext = 'jpg';
  let base64Body = dataInput.trim();
  const match = /^data:image\/(png|jpeg|jpg|webp|svg\+xml);base64,(.+)$/i.exec(base64Body);
  if (match) {
    const rawType = match[1].toLowerCase();
    ext = rawType === 'jpeg' ? 'jpg' : rawType === 'svg+xml' ? 'svg' : rawType;
    base64Body = match[2];
  }
  const buffer = Buffer.from(base64Body, 'base64');
  if (!buffer.length || buffer.length > 3 * 1024 * 1024) {
    throw new HttpError(400, 'Snapshot must be a valid base64 image under 3MB.');
  }
  const filename = `snap_${crypto.randomUUID()}.${ext}`;
  fs.writeFileSync(path.join(evidenceDir, filename), buffer);
  return filename;
}

/**
 * Shared ingestion pipeline used by both POST /api/pipeline/incidents
 * and the built-in StoreGuard AI detection worker.
 */
export function ingestIncidentDetection(ctx, store, input) {
  const activityLabel = String(input.activityLabel || '').trim();
  const confidenceScore = Number(input.confidenceScore);
  if (!activityLabel || Number.isNaN(confidenceScore) || confidenceScore < 0 || confidenceScore > 1) {
    throw new HttpError(400, 'activityLabel and confidenceScore (0..1) are required.');
  }

  const settings = ctx.db.prepare('SELECT * FROM camera_settings WHERE store_id = ?').get(store.id);
  const detectionEnabled = settings ? Boolean(settings.detection_enabled) : true;
  const threshold = settings ? settings.confidence_threshold : 0.7;

  if (!detectionEnabled) {
    return { created: false, reason: 'Detection is disabled in store camera settings.' };
  }

  if (confidenceScore < threshold) {
    return {
      created: false,
      reason: `Confidence ${confidenceScore.toFixed(2)} is below alert threshold ${threshold.toFixed(2)}.`
    };
  }

  let cameraName = String(input.cameraName || 'Store camera').trim();
  let cameraLocation = String(input.cameraLocation || 'Main aisle').trim();
  let cameraId = null;

  if (input.cameraId) {
    const cam = ctx.db.prepare('SELECT * FROM cameras WHERE id = ? AND store_id = ?')
      .get(String(input.cameraId), store.id);
    if (!cam) {
      throw new HttpError(404, 'Referenced camera not found in this store.');
    }
    cameraId = cam.id;
    cameraName = cam.name;
    cameraLocation = cam.location;
  }

  let snapshotFilename = null;
  if (input.snapshotBuffer) {
    snapshotFilename = saveSnapshotBuffer(
      input.snapshotBuffer,
      input.snapshotContentType || 'image/jpeg',
      ctx.config.evidenceDir
    );
  } else if (input.snapshotBase64) {
    snapshotFilename = saveBase64Snapshot(input.snapshotBase64, ctx.config.evidenceDir);
  }

  let clipFilename = null;
  if (input.clipFilename) {
    clipFilename = path.basename(String(input.clipFilename));
  } else if (input.clipBase64 && typeof input.clipBase64 === 'string') {
    const clean = input.clipBase64.replace(/^data:video\/mp4;base64,/i, '').trim();
    const buf = Buffer.from(clean, 'base64');
    if (buf.length > 0 && buf.length <= 15 * 1024 * 1024) {
      clipFilename = `clip_${crypto.randomUUID()}.mp4`;
      fs.writeFileSync(path.join(ctx.config.evidenceDir, clipFilename), buf);
    }
  }

  const now = new Date().toISOString();
  const occurredAt = input.occurredAt ? new Date(input.occurredAt).toISOString() : now;
  const incidentId = `inc_${crypto.randomUUID()}`;

  ctx.db.exec('BEGIN');
  try {
    ctx.db.prepare(`
      INSERT INTO incidents (
        id, store_id, camera_id, camera_name, camera_location,
        occurred_at, activity_label, confidence_score, status, is_sample,
        snapshot_filename, clip_filename, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?)
    `).run(
      incidentId,
      store.id,
      cameraId,
      cameraName,
      cameraLocation,
      occurredAt,
      activityLabel,
      confidenceScore,
      snapshotFilename,
      clipFilename,
      now
    );

    const recipients = ctx.db.prepare(`
      SELECT u.id, u.email FROM users u
      LEFT JOIN notification_settings ns ON ns.user_id = u.id
      WHERE u.store_id = ? AND COALESCE(ns.enabled, 1) = 1
    `).all(store.id);

    const insertNotif = ctx.db.prepare(`
      INSERT INTO notifications (id, user_id, store_id, incident_id, title, message, is_read, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 0, ?)
    `);

    for (const recipient of recipients) {
      insertNotif.run(
        `ntf_${crypto.randomUUID()}`,
        recipient.id,
        store.id,
        incidentId,
        `Review requested: ${activityLabel}`,
        `${cameraName} (${cameraLocation}) flagged an activity for human review.`,
        now
      );
    }

    ctx.db.exec('COMMIT');
  } catch (err) {
    ctx.db.exec('ROLLBACK');
    throw err;
  }

  const created = ctx.db.prepare('SELECT * FROM incidents WHERE id = ?').get(incidentId);
  const formatted = formatIncident(created);

  ctx.eventBus?.publish(store.id, 'incident:created', { incident: formatted });
  ctx.firebase?.syncIncident?.(formatted).catch(() => {});
  ctx.firebase?.sendPushToStore?.(ctx.db, store.id, formatted).catch(() => {});

  if (ctx.mailer?.isConfigured() && ctx.config?.smtp?.alertEmails) {
    const emailRecipients = ctx.db.prepare(`
      SELECT u.email FROM users u
      LEFT JOIN notification_settings ns ON ns.user_id = u.id
      WHERE u.store_id = ? AND COALESCE(ns.enabled, 1) = 1
    `).all(store.id);
    const detailsUrl = `${ctx.config.appBaseUrl}/incident-details.html?id=${encodeURIComponent(incidentId)}`;
    for (const r of emailRecipients) {
      ctx.mailer.sendIncidentAlertEmail({
        to: r.email,
        storeName: store.name,
        incident: formatted,
        detailsUrl
      }).catch(() => {});
    }
  }

  return {
    created: true,
    incident: formatted
  };
}

export function pruneExpiredEvidence(ctx, storeId, retentionDays = 30) {
  const days = Math.max(1, Number(retentionDays) || 30);
  const cutoffIso = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  const expired = ctx.db.prepare(`
    SELECT id, snapshot_filename, clip_filename FROM incidents
    WHERE store_id = ? AND is_sample = 0 AND created_at < ?
  `).all(storeId, cutoffIso);
  if (!expired.length) return 0;

  for (const row of expired) {
    for (const fname of [row.snapshot_filename, row.clip_filename]) {
      if (!fname) continue;
      const p = path.join(ctx.config.evidenceDir, path.basename(fname));
      try {
        if (fs.existsSync(p)) fs.unlinkSync(p);
      } catch {
        // Ignore cleanup errors
      }
    }
    ctx.db.prepare('DELETE FROM incidents WHERE id = ?').run(row.id);
  }
  return expired.length;
}
