'use strict';
const crypto = require('crypto');

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return salt + ':' + hash;
}

function verifyPassword(password, stored) {
  try {
    const [salt, hash] = String(stored).split(':');
    const candidate = crypto.scryptSync(String(password), salt, 64);
    return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), candidate);
  } catch (e) {
    return false;
  }
}

function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie;
  if (!raw) return out;
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

function createSession(store, user) {
  const token = crypto.randomBytes(32).toString('hex');
  store.data.sessions[token] = {
    userId: user.id,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + SESSION_TTL_MS).toISOString()
  };
  store.save();
  return token;
}

function destroySession(store, token) {
  if (token && store.data.sessions[token]) {
    delete store.data.sessions[token];
    store.save();
  }
}

function sessionCookie(token) {
  return `bwe_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_TTL_MS / 1000}`;
}

function clearCookie() {
  return 'bwe_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0';
}

function getUser(store, req) {
  const token = parseCookies(req).bwe_session;
  if (!token) return { user: null, token: null };
  const session = store.data.sessions[token];
  if (!session) return { user: null, token };
  if (new Date(session.expiresAt).getTime() < Date.now()) {
    delete store.data.sessions[token];
    return { user: null, token };
  }
  const user = store.data.users.find(u => u.id === session.userId);
  return { user: user || null, token };
}

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  const host = req.headers.host;
  try {
    return new URL(origin).host === host;
  } catch (e) {
    return false;
  }
}

module.exports = { hashPassword, verifyPassword, parseCookies, createSession, destroySession, sessionCookie, clearCookie, getUser, sameOrigin };
