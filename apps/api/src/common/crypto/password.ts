import { randomBytes, scryptSync, timingSafeEqual } from 'crypto';

/**
 * Admin password hashing, from node:crypto only.
 *
 * scrypt rather than bcrypt/argon2: this project builds offline on its VMs, and
 * a native module would have to be rebuilt against each target's OpenSSL (which
 * has already bitten us with Prisma). Ironically, ews-crypto.ts already relies
 * on scrypt for key derivation, so it is a known quantity here.
 *
 * Stored format: `scrypt$<N>$<r>$<p>$<salt-b64>$<hash-b64>`. The cost
 * parameters live in the string so they can be raised later without
 * invalidating hashes already stored.
 */
const N = 16384;
const R = 8;
const P = 1;
const SALT_BYTES = 16;
const KEY_BYTES = 64;
const PREFIX = 'scrypt';
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
const POSITIVE_INT = /^[1-9][0-9]{0,9}$/;

export function hashPassword(plain: string): string {
  const salt = randomBytes(SALT_BYTES);
  const hash = scryptSync(plain, salt, KEY_BYTES, { N, r: R, p: P });
  return [PREFIX, N, R, P, salt.toString('base64'), hash.toString('base64')].join('$');
}

/** Never throws: any malformed stored value is simply "does not match". */
export function verifyPassword(plain: string, stored: string): boolean {
  try {
    if (typeof plain !== 'string' || typeof stored !== 'string') return false;
    const parts = stored.split('$');
    if (parts.length !== 6 || parts[0] !== PREFIX) return false;
    const [, nStr, rStr, pStr, saltB64, hashB64] = parts;
    if (![nStr, rStr, pStr].every((s) => POSITIVE_INT.test(s))) return false;
    if (!B64.test(saltB64) || !B64.test(hashB64)) return false;

    const n = Number(nStr);
    const r = Number(rStr);
    const p = Number(pStr);
    const salt = Buffer.from(saltB64, 'base64');
    const expected = Buffer.from(hashB64, 'base64');
    if (salt.length === 0 || expected.length === 0) return false;

    const actual = scryptSync(plain, salt, expected.length, {
      N: n,
      r,
      p,
      maxmem: 256 * n * r + 1024 * 1024,
    });
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}
