import { createHash, randomBytes, timingSafeEqual } from 'crypto';

/** One-time tokens (password reset, email verification). Only the hash is stored. */

export function hashToken(token: string): string {
  return createHash('sha256').update(String(token)).digest('hex');
}

export function createOneTimeToken(ttlMs: number, now = Date.now()) {
  const token = randomBytes(32).toString('hex');
  return { token, hash: hashToken(token), expiresAt: new Date(now + ttlMs) };
} 

/** Constant-time compare of a raw token against a stored hash. */
export function tokenMatches(token: string, storedHash?: string | null): boolean {
  if (!token || !storedHash) return false;
  const a = Buffer.from(hashToken(token), 'hex');
  const b = Buffer.from(storedHash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

export function isExpired(expiresAt?: Date | null, now = Date.now()): boolean {
  return !expiresAt || new Date(expiresAt).getTime() <= now;
}

/**
 * True if a JWT issued at `iatSeconds` predates the last password change.
 * One second of slack covers the token issued in the same request as the change.
 */
export function issuedBeforePasswordChange(iatSeconds: number | undefined, passwordChangedAt?: Date | null): boolean {
  if (!passwordChangedAt || !iatSeconds) return false;
  return iatSeconds * 1000 < new Date(passwordChangedAt).getTime() - 1000;
}

export const PASSWORD_RESET_TTL_MS = 60 * 60 * 1000; // 1 hour
export const EMAIL_VERIFY_TTL_MS = 48 * 60 * 60 * 1000; // 48 hours
export const RESET_REQUEST_COOLDOWN_MS = 60 * 1000; // 1 minute
