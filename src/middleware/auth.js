import { hashToken } from '../utils/crypto.js';
import { HttpError, parseCookies } from '../utils/http.js';

export function sanitizeUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    phone: row.phone || '',
    role: row.role,
    storeId: row.store_id,
    emailVerified: Boolean(row.email_verified),
    phoneVerified: Boolean(row.phone_verified),
    twoStepEnabled: Boolean(row.two_step_enabled),
    theme: row.theme || 'light',
    createdAt: row.created_at
  };
}

export function extractSessionToken(req) {
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) {
    const bearer = auth.slice(7).trim();
    if (bearer) return bearer;
  }
  const cookies = parseCookies(req);
  return cookies.sg_session || '';
}

export function authenticate(ctx, req) {
  const token = extractSessionToken(req);
  if (!token) return null;
  const tokenHash = hashToken(token);
  const now = new Date().toISOString();

  const row = ctx.db.prepare(`
    SELECT
      s.id AS session_id,
      s.expires_at AS session_expires_at,
      u.id, u.name, u.email, u.phone, u.role, u.store_id,
      u.email_verified, u.phone_verified, u.two_step_enabled,
      u.theme, u.created_at
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ?
  `).get(tokenHash, now);

  if (!row) return null;

  return {
    session: { id: row.session_id, expiresAt: row.session_expires_at },
    user: sanitizeUser(row)
  };
}

export function requireAuth(ctx, req) {
  const auth = authenticate(ctx, req);
  if (!auth) {
    throw new HttpError(401, 'Authentication required. Please sign in.');
  }
  return auth;
}

export function requireOwner(user) {
  if (!user || user.role !== 'owner') {
    throw new HttpError(403, 'Only the store owner is permitted to perform this action.');
  }
}
