'use strict';

const crypto = require('node:crypto');

const SESSION_COOKIE = 'santa_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const SCRYPT_KEYLEN = 64;

function scrypt(password, salt) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, SCRYPT_KEYLEN, (error, derived) => {
      if (error) reject(error);
      else resolve(derived);
    });
  });
}

/**
 * Асинхронный scrypt: не блокирует event loop при входе и регистрации.
 */
async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = (await scrypt(password, salt)).toString('hex');
  return { salt, hash };
}

async function verifyPassword(password, salt, hash) {
  const expected = Buffer.from(String(hash || ''), 'hex');
  if (expected.length !== SCRYPT_KEYLEN) return false;

  let actual;
  try {
    actual = await scrypt(password, salt);
  } catch {
    return false;
  }
  return crypto.timingSafeEqual(actual, expected);
}

/**
 * Синхронная версия нужна только один раз — при создании админа на старте,
 * до того как сервер начнёт принимать запросы.
 */
function hashPasswordSync(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, SCRYPT_KEYLEN).toString('hex');
  return { salt, hash };
}

function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

/**
 * В базе хранится только хеш токена сессии: утечка базы не даёт готовых cookie.
 */
function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function generatePassword(length = 12) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const bytes = crypto.randomBytes(length);
  let result = '';
  for (let i = 0; i < length; i += 1) {
    result += alphabet[bytes[i] % alphabet.length];
  }
  return result;
}

function makeInviteCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(6);
  let result = '';
  for (let i = 0; i < 6; i += 1) {
    result += alphabet[bytes[i] % alphabet.length];
  }
  return result;
}

function sessionCookie(token, maxAgeSeconds, { secure = false } = {}) {
  return [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`,
    secure ? 'Secure' : '',
  ]
    .filter(Boolean)
    .join('; ');
}

function clearSessionCookie({ secure = false } = {}) {
  return [
    `${SESSION_COOKIE}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
    secure ? 'Secure' : '',
  ]
    .filter(Boolean)
    .join('; ');
}

module.exports = {
  SESSION_COOKIE,
  SESSION_TTL_MS,
  hashPassword,
  hashPasswordSync,
  verifyPassword,
  randomToken,
  hashToken,
  generatePassword,
  makeInviteCode,
  sessionCookie,
  clearSessionCookie,
};
