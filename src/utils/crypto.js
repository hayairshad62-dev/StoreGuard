import crypto from 'node:crypto';

/**
 * Hash a password using scrypt and a random 16-byte salt.
 */
export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return { salt, hash: derived };
}

/**
 * Verify a plaintext password against stored salt + scrypt hash.
 */
export function verifyPassword(password, salt, expectedHash) {
  if (!password || !salt || !expectedHash) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHash, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

/**
 * Generate a cryptographically random opaque token and its SHA-256 hash.
 */
export function generateToken() {
  const token = crypto.randomBytes(32).toString('base64url');
  return { token, hash: hashToken(token) };
}

export function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

/**
 * Generate a 6-digit numeric verification code for two-step challenges.
 */
export function generateNumericCode() {
  return String(crypto.randomInt(100000, 999999));
}

/**
 * Encrypt sensitive camera credentials with AES-256-GCM.
 */
export function encryptSecret(plaintext, key) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

/**
 * Decrypt AES-256-GCM encrypted camera credentials on the backend.
 */
export function decryptSecret(payload, key) {
  const parts = String(payload || '').split('.');
  if (parts.length !== 3) {
    throw new Error('Invalid encrypted secret payload');
  }
  const [ivB64, tagB64, dataB64] = parts;
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(ivB64, 'base64url')
  );
  decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataB64, 'base64url')),
    decipher.final()
  ]);
  return decrypted.toString('utf8');
}
