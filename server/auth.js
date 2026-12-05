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

function oauthConfigFromEnv(env) {
  const cfg = {
    issuer: env.OAUTH_ISSUER || '',
    clientId: env.OAUTH_CLIENT_ID || '',
    clientSecret: env.OAUTH_CLIENT_SECRET || '',
    authorizeUrl: env.OAUTH_AUTH_URL || '',
    tokenUrl: env.OAUTH_TOKEN_URL || '',
    userinfoUrl: env.OAUTH_USERINFO_URL || '',
    scopes: env.OAUTH_SCOPES || 'openid email profile',
    label: env.OAUTH_LABEL || 'OIDC'
  };
  cfg.enabled = Boolean(cfg.clientId && (cfg.authorizeUrl || cfg.issuer));
  return cfg;
}

async function discoverOAuth(cfg) {
  if (cfg.authorizeUrl && cfg.tokenUrl && cfg.userinfoUrl) return cfg;
  if (!cfg.issuer) throw new Error('OAuth is not configured');
  const base = String(cfg.issuer).replace(/\/$/, '');
  const res = await fetch(`${base}/.well-known/openid-configuration`);
  if (!res.ok) throw new Error(`OIDC discovery failed: ${res.status}`);
  const doc = await res.json();
  return {
    ...cfg,
    authorizeUrl: cfg.authorizeUrl || doc.authorization_endpoint,
    tokenUrl: cfg.tokenUrl || doc.token_endpoint,
    userinfoUrl: cfg.userinfoUrl || doc.userinfo_endpoint
  };
}

function oauthAuthorizeUrl(cfg, state, redirectUri) {
  const u = new URL(cfg.authorizeUrl);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('client_id', cfg.clientId);
  u.searchParams.set('redirect_uri', redirectUri);
  u.searchParams.set('scope', cfg.scopes);
  u.searchParams.set('state', state);
  return u.toString();
}

async function oauthExchangeCode(cfg, code, redirectUri) {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret
  });
  const res = await fetch(cfg.tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString()
  });
  if (!res.ok) throw new Error(`Token exchange failed: ${res.status}`);
  return res.json();
}

async function oauthFetchUser(cfg, accessToken) {
  const res = await fetch(cfg.userinfoUrl, { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!res.ok) throw new Error(`Userinfo failed: ${res.status}`);
  return res.json();
}

function getOrCreateOAuthUser(store, profile) {
  const email = String(profile.email || '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('OAuth provider did not return a valid email');
  let user = store.data.users.find(u => u.email === email);
  if (user) return { user, created: false };
  user = {
    id: store.nextId('users'),
    email,
    name: String(profile.name || profile.preferred_username || email.split('@')[0]).slice(0, 80),
    role: store.data.users.length === 0 ? 'admin' : 'member',
    provider: 'oidc',
    passwordHash: null,
    createdAt: new Date().toISOString()
  };
  store.data.users.push(user);
  return { user, created: true };
}

module.exports = { hashPassword, verifyPassword, parseCookies, createSession, destroySession, sessionCookie, clearCookie, getUser, sameOrigin, oauthConfigFromEnv, discoverOAuth, oauthAuthorizeUrl, oauthExchangeCode, oauthFetchUser, getOrCreateOAuthUser };
