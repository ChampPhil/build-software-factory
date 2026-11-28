import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

/**
 * Hash a password as `scrypt$<salt>$<hash>`, the format the seed writes.
 *
 * password: the plain text.
 */
export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  return `scrypt$${salt}$${scryptSync(password, salt, 32).toString("hex")}`;
}

/**
 * Whether a password matches a stored hash. Unknown formats never match.
 *
 * password: the plain text the person typed.
 * stored: the value from users.password_hash.
 */
export function verifyPassword(password: string, stored: string): boolean {
  const [scheme, salt, hash] = stored.split("$");
  if (scheme !== "scrypt" || !salt || !hash) return false;
  const expected = Buffer.from(hash, "hex");
  const actual = scryptSync(password, salt, expected.length);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
