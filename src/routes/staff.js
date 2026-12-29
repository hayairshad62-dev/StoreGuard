import crypto from 'node:crypto';
import { requireAuth, requireOwner } from '../middleware/auth.js';
import { HttpError, isValidEmail, normalizeEmail, readJsonBody, sendJson } from '../utils/http.js';

export function registerStaffRoutes(router) {
  router.add('GET', '/api/staff', async (ctx, req, res) => {
    const { user } = requireAuth(ctx, req);
    const rows = ctx.db.prepare(`
      SELECT
        i.id, i.email, i.status, i.created_at, i.accepted_at, i.user_id,
        u.name AS user_name
      FROM staff_invitations i
      LEFT JOIN users u ON u.id = i.user_id
      WHERE i.store_id = ?
      ORDER BY i.created_at DESC
    `).all(user.storeId);

    sendJson(res, 200, {
      canManage: user.role === 'owner',
      staff: rows.map((r) => ({
        id: r.id,
        email: r.email,
        name: r.user_name || '',
        status: r.status,
        userId: r.user_id || null,
        createdAt: r.created_at,
        acceptedAt: r.accepted_at || null
      }))
    });
  });

  router.add('POST', '/api/staff/invite', async (ctx, req, res) => {
    const { user } = requireAuth(ctx, req);
    requireOwner(user);

    const body = await readJsonBody(req);
    const email = normalizeEmail(body.email);

    if (!isValidEmail(email)) {
      throw new HttpError(400, 'Please enter a valid staff email address.');
    }
    if (email === user.email) {
      throw new HttpError(400, 'You are already the owner of this store.');
    }

    const existingInvite = ctx.db.prepare(
      'SELECT id FROM staff_invitations WHERE store_id = ? AND email = ?'
    ).get(user.storeId, email);
    if (existingInvite) {
      throw new HttpError(409, 'This email is already on the staff list.');
    }

    const existingUser = ctx.db.prepare('SELECT id, store_id FROM users WHERE email = ?').get(email);
    if (existingUser) {
      throw new HttpError(409, 'An account with this email is already registered.');
    }

    const id = `inv_${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    ctx.db.prepare(`
      INSERT INTO staff_invitations (id, store_id, email, invited_by_user_id, status, user_id, created_at, accepted_at)
      VALUES (?, ?, ?, ?, 'Pending', NULL, ?, NULL)
    `).run(id, user.storeId, email, user.id, now);

    const storeRow = ctx.db.prepare('SELECT name FROM stores WHERE id = ?').get(user.storeId);
    let emailSent = false;
    if (ctx.mailer?.isConfigured()) {
      const signupUrl = `${ctx.config.appBaseUrl}/signup.html?email=${encodeURIComponent(email)}`;
      const mailRes = await ctx.mailer.sendStaffInviteEmail({
        to: email,
        storeName: storeRow?.name || 'StoreGuard AI Store',
        inviterName: user.name,
        signupUrl
      });
      emailSent = Boolean(mailRes.sent);
    }

    sendJson(res, 201, {
      invitation: {
        id,
        email,
        name: '',
        status: 'Pending',
        userId: null,
        createdAt: now,
        acceptedAt: null
      },
      emailSent,
      message: emailSent
        ? `Staff invitation emailed to ${email}. They can now create an account to join your store.`
        : 'Staff invitation recorded. The employee can now create an account using this email to join your store.'
    });
  });

  router.add('DELETE', '/api/staff/:id', async (ctx, req, res, params) => {
    const { user } = requireAuth(ctx, req);
    requireOwner(user);

    const invite = ctx.db.prepare(
      'SELECT * FROM staff_invitations WHERE id = ? AND store_id = ?'
    ).get(params.id, user.storeId);

    if (!invite) {
      throw new HttpError(404, 'Staff member or invitation not found.');
    }

    ctx.db.exec('BEGIN');
    try {
      ctx.db.prepare('DELETE FROM staff_invitations WHERE id = ?').run(invite.id);
      if (invite.user_id) {
        // Removing an active staff member revokes their sessions and store account
        ctx.db.prepare('DELETE FROM users WHERE id = ? AND store_id = ? AND role = ?')
          .run(invite.user_id, user.storeId, 'staff');
      }
      ctx.db.exec('COMMIT');
    } catch (err) {
      ctx.db.exec('ROLLBACK');
      throw err;
    }

    sendJson(res, 200, { message: 'Staff member removed and store access revoked.' });
  });
}
