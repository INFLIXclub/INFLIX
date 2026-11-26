import {
  createHash,
  createHmac,
  randomBytes,
  randomInt,
  scrypt as scryptCallback,
  timingSafeEqual,
} from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCallback);

const SCRYPT_OPTIONS = {
  N: 32768,
  r: 8,
  p: 1,
  maxmem: 64 * 1024 * 1024,
};

const KEY_LENGTH = 64;

export function generateId() {
  return randomBytes(16).toString('hex');
}

export function generateSessionToken() {
  return randomBytes(32).toString('base64url');
}

export function generateOtp() {
  return randomInt(0, 1_000_000).toString().padStart(6, '0');
}

export function generateRandomToken() {
  return randomBytes(32).toString('base64url');
}

export function hashAuthToken(token) {
  const pepper = process.env.AUTH_TOKEN_PEPPER;

  if (!pepper || Buffer.byteLength(pepper) < 32) {
    throw new Error('AUTH_TOKEN_PEPPER must be configured with at least 32 bytes.');
  }

  return createHmac('sha256', pepper)
    .update(token, 'utf8')
    .digest('hex');
}

export function hashPassword(password) {
  return passwordHash(password);
}

async function passwordHash(password) {
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
    throw new Error('Password must contain between 8 and 128 characters.');
  }

  const salt = randomBytes(16);

  const derivedKey = await scrypt(
    password,
    salt,
    KEY_LENGTH,
    SCRYPT_OPTIONS,
  );

  return [
    'scrypt',
    SCRYPT_OPTIONS.N,
    SCRYPT_OPTIONS.r,
    SCRYPT_OPTIONS.p,
    salt.toString('hex'),
    derivedKey.toString('hex'),
  ].join('$');
}

export async function verifyPassword(password, storedHash) {
  if (
    typeof password !== 'string' ||
    typeof storedHash !== 'string' ||
    password.length > 128
  ) {
    return false;
  }

  const parts = storedHash.split('$');

  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;

  const [, nText, rText, pText, saltHex, keyHex] = parts;
  const N = Number(nText);
  const r = Number(rText);
  const p = Number(pText);

  if (
    N !== SCRYPT_OPTIONS.N ||
    r !== SCRYPT_OPTIONS.r ||
    p !== SCRYPT_OPTIONS.p ||
    !/^[a-f0-9]{32}$/i.test(saltHex) ||
    !/^[a-f0-9]{128}$/i.test(keyHex)
  ) {
    return false;
  }

  const expected = Buffer.from(keyHex, 'hex');

  const actual = await scrypt(
    password,
    Buffer.from(saltHex, 'hex'),
    KEY_LENGTH,
    SCRYPT_OPTIONS,
  );

  return timingSafeEqual(actual, expected);
}

export function constantTimeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;

  const left = Buffer.from(a);
  const right = Buffer.from(b);

  if (left.length !== right.length) return false;

  return timingSafeEqual(left, right);
}

export function hashValue(value) {
  return createHash('sha256')
    .update(value, 'utf8')
    .digest('hex');
}
