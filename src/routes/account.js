import crypto from 'node:crypto';
import { requireAuth, sanitizeUser } from '../middleware/auth.js';
import { generateNumericCode, hashToken } from '../utils/crypto.js';
import { HttpError, isValidEmail, normalizeEmail, readJsonBody, sendJson } from '../utils/http.js';

export function registerAccountRoutes(router) {
  router.add('PUT', '/api/account', async (ctx, req, res) => {
    const { user } = requireAuth(ctx, req);
    const body = await readJsonBody(req);
    const name = String(body.name || '').trim();
    const email = normalizeEmail(body.email);
    const phone = String(body.phone || '').trim();

    if (!name || name.length < 2) {
      throw new HttpError(400, 'Full name must be at least 2 characters.');
    }
    if (!isValidEmail(email)) {
      throw new HttpError(400, 'Please enter a valid email address.');
    }

    const conflict = ctx.db.prepare('SELECT id FROM users WHERE email = ? AND id != ?').get(email, user.id);
    if (conflict) {
      throw new HttpError(409, 'Another account is already using that email address.');
    }

    const now = new Date().toISOString();
    const emailChanged = email !== user.email;
    const phoneChanged = phone !== user.phone;

    ctx.db.prepare(`
      UPDATE users
      SET name = ?, email = ?, phone = ?,
          email_verified = CASE WHEN ? THEN 0 ELSE email_verified END,
          phone_verified = CASE WHEN ? THEN 0 ELSE phone_verified END,
          updated_at = ?
      WHERE id = ?
    `).run(name, email, phone, emailChanged ? 1 : 0, phoneChanged ? 1 : 0, now, user.id);

    const updated = ctx.db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
    sendJson(res, 200, { user: sanitizeUser(updated), message: 'Account details saved.' });
  });

  router.add('POST', '/api/account/verify-email', async (ctx, req, res) => {
    const { user } = requireAuth(ctx, req);
    const now = new Date();
    if (ctx.mailer?.isConfigured()) {
      const code = generateNumericCode();
      const expiresAt = new Date(now.getTime() + 15 * 60 * 1000).toISOString();
      ctx.db.prepare(`
        INSERT INTO email_verifications (id, user_id, code_hash, expires_at, used, created_at)
        VALUES (?, ?, ?, ?, 0, ?)
      `).run(`ev_${crypto.randomUUID()}`, user.id, hashToken(code), expiresAt, now.toISOString());

      const mailRes = await ctx.mailer.sendVerificationCodeEmail({ to: user.email, code });
      if (!mailRes.sent) {
        throw new HttpError(502, `Unable to send verification email: ${mailRes.reason}`);
      }
      sendJson(res, 200, {
        requiresCode: true,
        emailSent: true,
        message: `Verification code sent to ${user.email}.`
      });
      return;
    }

    ctx.db.prepare('UPDATE users SET email_verified = 1, updated_at = ? WHERE id = ?')
      .run(now.toISOString(), user.id);
    const updated = ctx.db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
    sendJson(res, 200, {
      requiresCode: false,
      user: sanitizeUser(updated),
      message: 'Email marked verified (SMTP not configured; local verification used).'
    });
  });

  router.add('POST', '/api/account/confirm-email', async (ctx, req, res) => {
    const { user } = requireAuth(ctx, req);
    const body = await readJsonBody(req);
    const code = String(body.code || '').trim();
    if (!code) {
      throw new HttpError(400, 'Verification code is required.');
    }
    const now = new Date().toISOString();
    const row = ctx.db.prepare(`
      SELECT * FROM email_verifications
      WHERE user_id = ? AND used = 0 AND expires_at > ?
      ORDER BY created_at DESC LIMIT 1
    `).get(user.id, now);
    if (!row || row.code_hash !== hashToken(code)) {
      throw new HttpError(400, 'Invalid or expired verification code.');
    }
    ctx.db.prepare('UPDATE email_verifications SET used = 1 WHERE id = ?').run(row.id);
    ctx.db.prepare('UPDATE users SET email_verified = 1, updated_at = ? WHERE id = ?').run(now, user.id);
    const updated = ctx.db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
    sendJson(res, 200, {
      user: sanitizeUser(updated),
      message: 'Email verified successfully.'
    });
  });

  router.add('POST', '/api/account/verify-phone', async (ctx, req, res) => {
    const { user } = requireAuth(ctx, req);
    if (!user.phone) {
      throw new HttpError(400, 'Add a phone number in Edit account details before verifying.');
    }
    const now = new Date();
    if (ctx.sms?.isConfigured()) {
      const code = generateNumericCode();
      const expiresAt = new Date(now.getTime() + 15 * 60 * 1000).toISOString();
      ctx.db.prepare(`
        INSERT INTO phone_verifications (id, user_id, phone, code_hash, expires_at, used, created_at)
        VALUES (?, ?, ?, ?, ?, 0, ?)
      `).run(`pv_${crypto.randomUUID()}`, user.id, user.phone, hashToken(code), expiresAt, now.toISOString());

      const smsRes = await ctx.sms.sendVerificationCode({ to: user.phone, code });
      if (!smsRes.sent) {
        throw new HttpError(502, `Unable to send verification SMS: ${smsRes.reason}`);
      }
      sendJson(res, 200, {
        requiresCode: true,
        smsSent: true,
        message: `Verification code sent via SMS to ${user.phone}.`
      });
      return;
    }

    ctx.db.prepare('UPDATE users SET phone_verified = 1, updated_at = ? WHERE id = ?')
      .run(now.toISOString(), user.id);
    const updated = ctx.db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
    sendJson(res, 200, {
      requiresCode: false,
      user: sanitizeUser(updated),
      message: 'Phone marked verified (Twilio SMS not configured; local verification used).'
    });
  });

  router.add('POST', '/api/account/confirm-phone', async (ctx, req, res) => {
    const { user } = requireAuth(ctx, req);
    const body = await readJsonBody(req);
    const code = String(body.code || '').trim();
    if (!code) {
      throw new HttpError(400, 'Verification code is required.');
    }
    const now = new Date().toISOString();
    const row = ctx.db.prepare(`
      SELECT * FROM phone_verifications
      WHERE user_id = ? AND phone = ? AND used = 0 AND expires_at > ?
      ORDER BY created_at DESC LIMIT 1
    `).get(user.id, user.phone, now);
    if (!row || row.code_hash !== hashToken(code)) {
      throw new HttpError(400, 'Invalid or expired SMS verification code.');
    }
    ctx.db.prepare('UPDATE phone_verifications SET used = 1 WHERE id = ?').run(row.id);
    ctx.db.prepare('UPDATE users SET phone_verified = 1, updated_at = ? WHERE id = ?').run(now, user.id);
    const updated = ctx.db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
    sendJson(res, 200, {
      user: sanitizeUser(updated),
      message: 'Phone number verified successfully.'
    });
  });

  router.add('PUT', '/api/account/two-step', async (ctx, req, res) => {
    const { user } = requireAuth(ctx, req);
    const body = await readJsonBody(req);
    const enabled = Boolean(body.enabled);
    const now = new Date().toISOString();
    ctx.db.prepare('UPDATE users SET two_step_enabled = ?, updated_at = ? WHERE id = ?')
      .run(enabled ? 1 : 0, now, user.id);
    const updated = ctx.db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
    sendJson(res, 200, {
      user: sanitizeUser(updated),
      message: enabled ? 'Two-step verification enabled.' : 'Two-step verification disabled.'
    });
  });

  router.add('PUT', '/api/account/theme', async (ctx, req, res) => {
    const { user } = requireAuth(ctx, req);
    const body = await readJsonBody(req);
    const theme = body.theme === 'dark' ? 'dark' : 'light';
    const now = new Date().toISOString();
    ctx.db.prepare('UPDATE users SET theme = ?, updated_at = ? WHERE id = ?').run(theme, now, user.id);
    const updated = ctx.db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
    sendJson(res, 200, { user: sanitizeUser(updated) });
  });

  router.add('GET', '/api/settings/notifications', async (ctx, req, res) => {
    const { user } = requireAuth(ctx, req);
    const row = ctx.db.prepare('SELECT * FROM notification_settings WHERE user_id = ?').get(user.id);
    sendJson(res, 200, {
      settings: {
        enabled: row ? Boolean(row.enabled) : true,
        vibration: row ? Boolean(row.vibration) : true,
        flashing: row ? Boolean(row.flashing) : false
      }
    });
  });

  router.add('PUT', '/api/settings/notifications', async (ctx, req, res) => {
    const { user } = requireAuth(ctx, req);
    const body = await readJsonBody(req);
    const enabled = body.enabled !== undefined ? Boolean(body.enabled) : true;
    const vibration = body.vibration !== undefined ? Boolean(body.vibration) : true;
    const flashing = body.flashing !== undefined ? Boolean(body.flashing) : false;
    const now = new Date().toISOString();

    ctx.db.prepare(`
      INSERT INTO notification_settings (user_id, enabled, vibration, flashing, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET
        enabled = excluded.enabled,
        vibration = excluded.vibration,
        flashing = excluded.flashing,
        updated_at = excluded.updated_at
    `).run(user.id, enabled ? 1 : 0, vibration ? 1 : 0, flashing ? 1 : 0, now);

    sendJson(res, 200, {
      settings: { enabled, vibration, flashing },
      message: 'Notification preferences saved.'
    });
  });
}
