import crypto from 'node:crypto';

export const SESSION_COOKIE = 'bn_session';
export const VISITOR_COOKIE = 'bn_visitor';
export const SESSION_MAX_AGE = 30 * 24 * 60 * 60; // 30 days
export const VISITOR_MAX_AGE = 365 * 24 * 60 * 60; // 1 year

const KEY_LEN = 64;
const VISITOR_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, KEY_LEN).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password, storedHash) {
  if (typeof storedHash !== 'string' || !storedHash.includes(':')) return false;
  const [salt, expectedHex] = storedHash.split(':');
  if (!salt || !expectedHex || !/^[0-9a-f]+$/i.test(expectedHex)) return false;
  try {
    const expected = Buffer.from(expectedHex, 'hex');
    const actual = crypto.scryptSync(String(password), salt, expected.length);
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function createSession(db, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const now = new Date();
  const createdAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + SESSION_MAX_AGE * 1000).toISOString();
  db.prepare(
    'INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)'
  ).run(token, userId, createdAt, expiresAt);
  return { token, createdAt, expiresAt };
}

export function getSessionUser(db, token) {
  if (!token) return null;
  const now = new Date().toISOString();
  const row = db.prepare(
    `SELECT u.id, u.username, s.expires_at
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token = ? AND s.expires_at > ?`
  ).get(token, now);
  if (!row) return null;
  return { id: row.id, username: row.username };
}

export function deleteSession(db, token) {
  if (!token) return;
  db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
}

export function parseCookies(header) {
  const cookies = {};
  if (typeof header !== 'string' || !header) return cookies;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    const raw = part.slice(eq + 1).trim();
    if (!name) continue;
    try {
      cookies[name] = decodeURIComponent(raw);
    } catch {
      cookies[name] = raw;
    }
  }
  return cookies;
}

export function buildCookie(name, value, maxAge) {
  return `${name}=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}`;
}

export function sessionCookie(token) {
  return buildCookie(SESSION_COOKIE, token, SESSION_MAX_AGE);
}

export function expiredSessionCookie() {
  return buildCookie(SESSION_COOKIE, '', 0);
}

export function isValidVisitorId(value) {
  return typeof value === 'string' && VISITOR_RE.test(value);
}

export function generateVisitorId() {
  return crypto.randomUUID();
}

export function visitorCookie(visitorId) {
  return buildCookie(VISITOR_COOKIE, visitorId, VISITOR_MAX_AGE);
}

export function ensureVisitorId(current, newCookies = []) {
  if (isValidVisitorId(current)) return current;
  const visitorId = generateVisitorId();
  newCookies.push(visitorCookie(visitorId));
  return visitorId;
}
