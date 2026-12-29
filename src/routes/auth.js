import crypto from 'node:crypto';
import {
  generateNumericCode,
  generateToken,
  hashPassword,
  hashToken,
  verifyPassword
} from '../utils/crypto.js';
import {
  HttpError,
  buildSessionCookie,
  clearSessionCookie,
  isValidEmail,
  normalizeEmail,
  readJsonBody,
  sendJson
} from '../utils/http.js';
import { createSampleIncidentForStore } from '../db/database.js';
import { authenticate, requireAuth, sanitizeUser } from '../middleware/auth.js';
import { getClientIp } from '../middleware/rateLimit.js';

function createSession(ctx, userId, req) {
  const { token, hash } = generateToken();
  const id = `ses_${crypto.randomUUID()}`;
  const now = new Date();
  const expiresAt = new Date(now.getTime() + ctx.config.sessionTtlMs);
  const userAgent = String(req.headers['user-agent'] || '').slice(0, 200);

  ctx.db.prepare(`
    INSERT INTO sessions (id, token_hash, user_id, user_agent, expires_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(id, hash, userId, userAgent, expiresAt.toISOString(), now.toISOString());

  const cookie = buildSessionCookie(
    token,
    ctx.config.sessionTtlMs / 1000,
    ctx.config.cookieSecure
  );
  return { token, cookie, sessionId: id };
}

export function registerAuthRoutes(router) {
  router.add('POST', '/api/auth/signup', async (ctx, req, res) => {
    ctx.rateLimiter?.assertAllowed(`signup:${getClientIp(req, ctx.config.trustProxy)}`);
    const body = await readJsonBody(req);
    const name = String(body.name || '').trim();
    const email = normalizeEmail(body.email);
    const password = String(body.password || '');

    if (!name || name.length < 2) {
      throw new HttpError(400, 'Please enter your full name.');
    }
    if (!isValidEmail(email)) {
      throw new HttpError(400, 'Please enter a valid email address.');
    }
    if (password.length < 8) {
      throw new HttpError(400, 'Password must be at least 8 characters long.');
    }

    const existing = ctx.db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (existing) {
      throw new HttpError(409, 'An account with this email already exists.');
    }

    const now = new Date().toISOString();
    const userId = `usr_${crypto.randomUUID()}`;
    const { salt, hash } = hashPassword(password);

    // Check if this email has a pending staff invitation
    const invite = ctx.db.prepare(`
      SELECT id, store_id FROM staff_invitations
      WHERE email = ? AND status = 'Pending'
      ORDER BY created_at DESC LIMIT 1
    `).get(email);

    let storeId;
    let role;

    ctx.db.exec('BEGIN');
    try {
      if (invite) {
        storeId = invite.store_id;
        role = 'staff';
      } else {
        storeId = `str_${crypto.randomUUID()}`;
        role = 'owner';
        const pipelineKey = `sgp_${crypto.randomBytes(24).toString('hex')}`;
        ctx.db.prepare(`
          INSERT INTO stores (id, name, phone, address, owner_id, pipeline_key, created_at, updated_at)
          VALUES (?, ?, '', '', ?, ?, ?, ?)
        `).run(storeId, `${name}'s Store`, '', pipelineKey, now, now);

        ctx.db.prepare(`
          INSERT INTO camera_settings (store_id, detection_enabled, video_quality, confidence_threshold, storage_retention_days, updated_at)
          VALUES (?, 1, 'Auto', 0.70, 30, ?)
        `).run(storeId, now);

        createSampleIncidentForStore(ctx.db, storeId);
      }

      ctx.db.prepare(`
        INSERT INTO users (
          id, name, email, phone, password_hash, password_salt, role, store_id,
          email_verified, phone_verified, two_step_enabled, theme, created_at, updated_at
        ) VALUES (?, ?, ?, '', ?, ?, ?, ?, 0, 0, 0, 'light', ?, ?)
      `).run(userId, name, email, hash, salt, role, storeId, now, now);

      ctx.db.prepare(`
        INSERT INTO notification_settings (user_id, enabled, vibration, flashing, updated_at)
        VALUES (?, 1, 1, 0, ?)
      `).run(userId, now);

      if (invite) {
        ctx.db.prepare(`
          UPDATE staff_invitations
          SET status = 'Active', user_id = ?, accepted_at = ?
          WHERE id = ?
        `).run(userId, now, invite.id);
      }

      ctx.db.exec('COMMIT');
    } catch (err) {
      ctx.db.exec('ROLLBACK');
      throw err;
    }

    const userRow = ctx.db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    const { token, cookie } = createSession(ctx, userId, req);

    sendJson(
      res,
      201,
      {
        user: sanitizeUser(userRow),
        token,
        joinedViaInvitation: Boolean(invite)
      },
      { 'Set-Cookie': cookie }
    );
  });

  router.add('POST', '/api/auth/login', async (ctx, req, res) => {
    ctx.rateLimiter?.assertAllowed(`login:${getClientIp(req, ctx.config.trustProxy)}`);
    const body = await readJsonBody(req);
    const email = normalizeEmail(body.email);
    const password = String(body.password || '');

    if (!isValidEmail(email) || !password) {
      throw new HttpError(400, 'Enter your email and password.');
    }

    ctx.loginLockout?.assertNotLocked(email);

    const userRow = ctx.db.prepare('SELECT * FROM users WHERE email = ?').get(email);
    if (!userRow || !verifyPassword(password, userRow.password_salt, userRow.password_hash)) {
      ctx.loginLockout?.recordFailure(email);
      throw new HttpError(401, 'Invalid email or password.');
    }

    ctx.loginLockout?.clear(email);

    if (userRow.two_step_enabled) {
      const code = generateNumericCode();
      const challengeId = `2fa_${crypto.randomUUID()}`;
      const now = new Date();
      const expiresAt = new Date(now.getTime() + 5 * 60 * 1000).toISOString();

      ctx.db.prepare(`
        INSERT INTO two_step_challenges (id, user_id, code_hash, expires_at, used, created_at)
        VALUES (?, ?, ?, ?, 0, ?)
      `).run(challengeId, userRow.id, hashToken(code), expiresAt, now.toISOString());

      const payload = {
        requiresTwoStep: true,
        challengeId,
        emailSent: false,
        message: 'Two-step verification is enabled. Enter the 6-digit verification code.'
      };
      if (ctx.mailer?.isConfigured()) {
        const mailRes = await ctx.mailer.sendTwoStepCodeEmail({ to: userRow.email, code });
        payload.emailSent = Boolean(mailRes.sent);
        if (mailRes.sent) {
          payload.message = `Verification code emailed to ${userRow.email}.`;
        }
      }
      if (!payload.emailSent && process.env.NODE_ENV !== 'production') {
        payload.devVerificationCode = code;
      }
      sendJson(res, 200, payload);
      return;
    }

    const { token, cookie } = createSession(ctx, userRow.id, req);
    sendJson(
      res,
      200,
      {
        requiresTwoStep: false,
        user: sanitizeUser(userRow),
        token
      },
      { 'Set-Cookie': cookie }
    );
  });

  router.add('POST', '/api/auth/verify-two-step', async (ctx, req, res) => {
    ctx.rateLimiter?.assertAllowed(`2fa:${getClientIp(req, ctx.config.trustProxy)}`);
    const body = await readJsonBody(req);
    const challengeId = String(body.challengeId || '').trim();
    const code = String(body.code || '').trim();

    if (!challengeId || !code) {
      throw new HttpError(400, 'Verification challenge ID and 6-digit code are required.');
    }

    const now = new Date().toISOString();
    const challenge = ctx.db.prepare(`
      SELECT * FROM two_step_challenges
      WHERE id = ? AND used = 0 AND expires_at > ?
    `).get(challengeId, now);

    if (!challenge || challenge.code_hash !== hashToken(code)) {
      throw new HttpError(401, 'Invalid or expired verification code.');
    }

    ctx.db.prepare('UPDATE two_step_challenges SET used = 1 WHERE id = ?').run(challengeId);
    const userRow = ctx.db.prepare('SELECT * FROM users WHERE id = ?').get(challenge.user_id);
    if (!userRow) {
      throw new HttpError(404, 'Account not found.');
    }

    const { token, cookie } = createSession(ctx, userRow.id, req);
    sendJson(
      res,
      200,
      {
        user: sanitizeUser(userRow),
        token
      },
      { 'Set-Cookie': cookie }
    );
  });

  router.add('GET', '/api/auth/me', async (ctx, req, res) => {
    const auth = authenticate(ctx, req);
    if (!auth) {
      throw new HttpError(401, 'Not signed in.');
    }
    const store = ctx.db.prepare('SELECT id, name, phone, address, owner_id FROM stores WHERE id = ?')
      .get(auth.user.storeId);
    sendJson(res, 200, {
      user: auth.user,
      store: store
        ? {
            id: store.id,
            name: store.name,
            phone: store.phone,
            address: store.address,
            ownerId: store.owner_id
          }
        : null
    });
  });

  router.add('POST', '/api/auth/logout', async (ctx, req, res) => {
    const auth = authenticate(ctx, req);
    if (auth) {
      ctx.db.prepare('DELETE FROM sessions WHERE id = ?').run(auth.session.id);
    }
    sendJson(
      res,
      200,
      { message: 'Signed out.' },
      { 'Set-Cookie': clearSessionCookie(ctx.config.cookieSecure) }
    );
  });

  router.add('POST', '/api/auth/logout-others', async (ctx, req, res) => {
    const { user, session } = requireAuth(ctx, req);
    const info = ctx.db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?')
      .run(user.id, session.id);
    sendJson(res, 200, {
      message: 'Signed out of all other devices.',
      revokedSessions: info.changes
    });
  });

  router.add('POST', '/api/auth/change-password', async (ctx, req, res) => {
    const { user, session } = requireAuth(ctx, req);
    const body = await readJsonBody(req);
    const currentPassword = String(body.currentPassword || '');
    const newPassword = String(body.newPassword || '');

    if (!currentPassword || newPassword.length < 8) {
      throw new HttpError(400, 'Current password is required and new password must be at least 8 characters.');
    }

    const userRow = ctx.db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
    if (!verifyPassword(currentPassword, userRow.password_salt, userRow.password_hash)) {
      throw new HttpError(401, 'Current password is incorrect.');
    }

    const { salt, hash } = hashPassword(newPassword);
    const now = new Date().toISOString();
    ctx.db.prepare('UPDATE users SET password_hash = ?, password_salt = ?, updated_at = ? WHERE id = ?')
      .run(hash, salt, now, user.id);
    ctx.db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?')
      .run(user.id, session.id);

    sendJson(res, 200, { message: 'Password updated successfully.' });
  });

  router.add('POST', '/api/auth/forgot-password', async (ctx, req, res) => {
    ctx.rateLimiter?.assertAllowed(`forgot:${getClientIp(req, ctx.config.trustProxy)}`);
    const body = await readJsonBody(req);
    const email = normalizeEmail(body.email);
    if (!isValidEmail(email)) {
      throw new HttpError(400, 'Please enter a valid email address.');
    }

    const userRow = ctx.db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    const payload = {
      message: 'If an account matches that email, a password reset token has been generated.'
    };

    if (userRow) {
      const { token, hash } = generateToken();
      const now = new Date();
      const expiresAt = new Date(now.getTime() + 15 * 60 * 1000).toISOString();
      ctx.db.prepare(`
        INSERT INTO password_resets (id, user_id, token_hash, expires_at, used, created_at)
        VALUES (?, ?, ?, ?, 0, ?)
      `).run(`rst_${crypto.randomUUID()}`, userRow.id, hash, expiresAt, now.toISOString());

      let emailSent = false;
      if (ctx.mailer?.isConfigured()) {
        const resetUrl = `${ctx.config.appBaseUrl}/forgot-password.html?token=${encodeURIComponent(token)}`;
        const mailRes = await ctx.mailer.sendPasswordResetEmail({ to: email, resetToken: token, resetUrl });
        emailSent = Boolean(mailRes.sent);
      }
      payload.emailSent = emailSent;
      if (emailSent) {
        payload.message = 'Password reset instructions have been emailed to you.';
      } else if (process.env.NODE_ENV !== 'production') {
        payload.devResetToken = token;
      }
    }

    sendJson(res, 200, payload);
  });

  router.add('GET', '/api/auth/firebase-config', async (ctx, _req, res) => {
    const vapidKey = ctx.firebase.getVapidKey ? ctx.firebase.getVapidKey() : '';
    sendJson(res, 200, {
      enabled: ctx.firebase.isClientEnabled() && ctx.firebase.isAdminConfigured(),
      clientConfigured: ctx.firebase.isClientEnabled(),
      adminConfigured: ctx.firebase.isAdminConfigured(),
      pushEnabled: Boolean(ctx.firebase.isPushConfigured && ctx.firebase.isPushConfigured()),
      vapidKey: vapidKey || null,
      config: ctx.firebase.getClientConfig()
    });
  });

  router.add('POST', '/api/auth/firebase', async (ctx, req, res) => {
    ctx.rateLimiter?.assertAllowed(`firebase:${getClientIp(req, ctx.config.trustProxy)}`);
    const body = await readJsonBody(req);
    const decoded = await ctx.firebase.verifyIdToken(body.idToken);

    const uid = String(decoded.uid || '').trim();
    const email = normalizeEmail(decoded.email || '');
    const emailVerified = Boolean(decoded.email_verified);
    if (!uid || !isValidEmail(email)) {
      throw new HttpError(400, 'Firebase account must include a valid email address.');
    }
    const name = String(decoded.name || email.split('@')[0] || 'StoreGuard User').trim();

    let userRow = ctx.db.prepare('SELECT * FROM users WHERE firebase_uid = ? OR email = ?').get(uid, email);
    let isNewUser = false;
    let joinedViaInvitation = false;
    const now = new Date().toISOString();

    if (userRow) {
      ctx.db.prepare(`
        UPDATE users
        SET firebase_uid = COALESCE(firebase_uid, ?),
            email_verified = CASE WHEN ? THEN 1 ELSE email_verified END,
            updated_at = ?
        WHERE id = ?
      `).run(uid, emailVerified ? 1 : 0, now, userRow.id);
      userRow = ctx.db.prepare('SELECT * FROM users WHERE id = ?').get(userRow.id);
    } else {
      isNewUser = true;
      const userId = `usr_${crypto.randomUUID()}`;
      const randomSalt = crypto.randomBytes(16).toString('hex');
      const randomHash = crypto.randomBytes(64).toString('hex');

      const invite = ctx.db.prepare(`
        SELECT id, store_id FROM staff_invitations
        WHERE email = ? AND status = 'Pending'
        ORDER BY created_at DESC LIMIT 1
      `).get(email);

      let storeId;
      let role;
      ctx.db.exec('BEGIN');
      try {
        if (invite) {
          storeId = invite.store_id;
          role = 'staff';
          joinedViaInvitation = true;
        } else {
          storeId = `str_${crypto.randomUUID()}`;
          role = 'owner';
          const pipelineKey = `sgp_${crypto.randomBytes(24).toString('hex')}`;
          ctx.db.prepare(`
            INSERT INTO stores (id, name, phone, address, owner_id, pipeline_key, created_at, updated_at)
            VALUES (?, ?, '', '', ?, ?, ?, ?)
          `).run(storeId, `${name}'s Store`, '', pipelineKey, now, now);

          ctx.db.prepare(`
            INSERT INTO camera_settings (store_id, detection_enabled, video_quality, confidence_threshold, storage_retention_days, updated_at)
            VALUES (?, 1, 'Auto', 0.70, 30, ?)
          `).run(storeId, now);

          createSampleIncidentForStore(ctx.db, storeId);
        }

        ctx.db.prepare(`
          INSERT INTO users (
            id, name, email, phone, password_hash, password_salt, role, store_id,
            email_verified, phone_verified, two_step_enabled, theme, firebase_uid, created_at, updated_at
          ) VALUES (?, ?, ?, '', ?, ?, ?, ?, ?, 0, 0, 'light', ?, ?, ?)
        `).run(userId, name, email, randomHash, randomSalt, role, storeId, emailVerified ? 1 : 0, uid, now, now);

        ctx.db.prepare(`
          INSERT INTO notification_settings (user_id, enabled, vibration, flashing, updated_at)
          VALUES (?, 1, 1, 0, ?)
        `).run(userId, now);

        if (invite) {
          ctx.db.prepare(`
            UPDATE staff_invitations
            SET status = 'Active', user_id = ?, accepted_at = ?
            WHERE id = ?
          `).run(userId, now, invite.id);
        }

        ctx.db.exec('COMMIT');
      } catch (err) {
        ctx.db.exec('ROLLBACK');
        throw err;
      }

      userRow = ctx.db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    }

    const { token, cookie } = createSession(ctx, userRow.id, req);
    sendJson(
      res,
      isNewUser ? 201 : 200,
      {
        user: sanitizeUser(userRow),
        token,
        isNewUser,
        joinedViaInvitation
      },
      { 'Set-Cookie': cookie }
    );
  });

  router.add('POST', '/api/auth/reset-password', async (ctx, req, res) => {
    ctx.rateLimiter?.assertAllowed(`reset:${getClientIp(req, ctx.config.trustProxy)}`);
    const body = await readJsonBody(req);
    const token = String(body.token || '').trim();
    const newPassword = String(body.newPassword || '');

    if (!token || newPassword.length < 8) {
      throw new HttpError(400, 'Reset token and a new password (at least 8 characters) are required.');
    }

    const now = new Date().toISOString();
    const resetRow = ctx.db.prepare(`
      SELECT * FROM password_resets
      WHERE token_hash = ? AND used = 0 AND expires_at > ?
    `).get(hashToken(token), now);

    if (!resetRow) {
      throw new HttpError(400, 'Invalid or expired password reset token.');
    }

    const { salt, hash } = hashPassword(newPassword);
    ctx.db.exec('BEGIN');
    try {
      ctx.db.prepare('UPDATE users SET password_hash = ?, password_salt = ?, updated_at = ? WHERE id = ?')
        .run(hash, salt, now, resetRow.user_id);
      ctx.db.prepare('UPDATE password_resets SET used = 1 WHERE id = ?').run(resetRow.id);
      ctx.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(resetRow.user_id);
      ctx.db.exec('COMMIT');
    } catch (err) {
      ctx.db.exec('ROLLBACK');
      throw err;
    }

    sendJson(res, 200, { message: 'Password has been reset. Please sign in.' });
  });

  router.add('DELETE', '/api/auth/account', async (ctx, req, res) => {
    const { user } = requireAuth(ctx, req);
    const body = await readJsonBody(req);
    if (body.confirmation !== 'DELETE') {
      throw new HttpError(400, 'Type DELETE to confirm account deletion.');
    }

    ctx.db.exec('BEGIN');
    try {
      if (user.role === 'owner') {
        // Removing the store cascades users, cameras, incidents, invitations, reviews, notifications
        ctx.db.prepare('DELETE FROM stores WHERE id = ?').run(user.storeId);
      } else {
        ctx.db.prepare('DELETE FROM staff_invitations WHERE user_id = ?').run(user.id);
        ctx.db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
      }
      ctx.db.exec('COMMIT');
    } catch (err) {
      ctx.db.exec('ROLLBACK');
      throw err;
    }

    sendJson(
      res,
      200,
      { message: 'Account permanently deleted.' },
      { 'Set-Cookie': clearSessionCookie(ctx.config.cookieSecure) }
    );
  });
}
