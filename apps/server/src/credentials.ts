import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';
import { Secret, TOTP } from 'otpauth';

// @node-rs/argon2 uses 2 for Argon2id. Its ambient enum is incompatible with isolated modules.
const argonOptions = { algorithm: 2 as const, memoryCost: 65536, timeCost: 3, parallelism: 1 };

// Used only to equalize the cost of a failed login for an unknown account.
const dummyHash = hash(randomBytes(32), argonOptions);

export const hashPassword = (password: string) => hash(password, argonOptions);
export async function verifyPassword(value: string, stored?: string) {
  const result = await verify(stored ?? await dummyHash, value);
  return stored !== undefined && result;
}

export const newToken = () => randomBytes(32).toString('base64url');

export function tokenDigest(value: string, key: Buffer) {
  return createHmac('sha256', key).update(value).digest('hex');
}

export function tokenEquals(first: string, second: string, key: Buffer) {
  return timingSafeEqual(Buffer.from(tokenDigest(first, key), 'hex'), Buffer.from(tokenDigest(second, key), 'hex'));
}

export function encryptSecret(value: string, key: Buffer, userId: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(userId));
  const content = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), content]).toString('base64url');
}

export function decryptSecret(value: string, key: Buffer, userId: string) {
  const bytes = Buffer.from(value, 'base64url');
  const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
  cipher.setAAD(Buffer.from(userId));
  cipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8');
}

export function createTotp(username: string, secret = new Secret({ size: 20 })) {
  return new TOTP({ issuer: 'STAGE INVENTORY', label: username, secret, digits: 6, period: 30 });
}

export function verifyTotp(secret: string, token: string, now: Date) {
  if (!/^\d{6}$/.test(token)) return null;
  const totp = createTotp('', Secret.fromBase32(secret));
  const delta = totp.validate({ token, timestamp: now.getTime(), window: 1 });
  return delta === null ? null : BigInt(Math.floor(now.getTime() / 30_000) + delta);
}
