import { HttpError } from '../utils/http.js';

export function getClientIp(req, trustProxy = false) {
  if (trustProxy) {
    const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (fwd) return fwd;
  }
  return req.socket?.remoteAddress || '127.0.0.1';
}

export function createRateLimiter({ windowMs = 60_000, max = 40 } = {}) {
  const hits = new Map();

  function check(key) {
    const now = Date.now();
    const cutoff = now - windowMs;
    const arr = (hits.get(key) || []).filter((ts) => ts > cutoff);
    if (arr.length >= max) {
      hits.set(key, arr);
      const retryAfterSec = Math.max(1, Math.ceil((arr[0] + windowMs - now) / 1000));
      return { allowed: false, remaining: 0, retryAfterSec };
    }
    arr.push(now);
    hits.set(key, arr);
    return { allowed: true, remaining: Math.max(0, max - arr.length), retryAfterSec: 0 };
  }

  function assertAllowed(key, message = 'Too many requests. Please try again shortly.') {
    const res = check(key);
    if (!res.allowed) {
      throw new HttpError(429, `${message} (Retry in ${res.retryAfterSec}s)`);
    }
    return res;
  }

  return { check, assertAllowed };
}

export function createLoginLockout({ maxFailures = 8, lockMs = 15 * 60_000 } = {}) {
  const state = new Map();

  function assertNotLocked(email) {
    const key = String(email || '').trim().toLowerCase();
    const entry = state.get(key);
    if (!entry) return;
    if (entry.lockedUntil && Date.now() < entry.lockedUntil) {
      const mins = Math.max(1, Math.ceil((entry.lockedUntil - Date.now()) / 60_000));
      throw new HttpError(429, `Too many failed sign-in attempts. Try again in ${mins} minute(s).`);
    }
    if (entry.lockedUntil && Date.now() >= entry.lockedUntil) {
      state.delete(key);
    }
  }

  function recordFailure(email) {
    const key = String(email || '').trim().toLowerCase();
    if (!key) return;
    const entry = state.get(key) || { count: 0, lockedUntil: 0 };
    entry.count += 1;
    if (entry.count >= maxFailures) {
      entry.lockedUntil = Date.now() + lockMs;
    }
    state.set(key, entry);
  }

  function clear(email) {
    const key = String(email || '').trim().toLowerCase();
    state.delete(key);
  }

  return { assertNotLocked, recordFailure, clear };
}
