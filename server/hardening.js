'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function configFromEnv(env) {
  return {
    rateWindowMs: Number(env.BWE_RATE_WINDOW_MS || 60000),
    rateMax: Number(env.BWE_RATE_MAX || 300),
    rateMaxAuth: Number(env.BWE_RATE_MAX_AUTH || 10),
    backupIntervalMs: Number(env.BWE_BACKUP_INTERVAL_MS || 6 * 60 * 60 * 1000),
    backupKeep: Number(env.BWE_BACKUP_KEEP || 10)
  };
}

function clientKey(req) {
  return (req.socket && req.socket.remoteAddress) || 'unknown';
}

function createRateLimiter(cfg) {
  cfg = cfg || {};
  const windowMs = cfg.rateWindowMs || 60000;
  const buckets = new Map();
  return function check(req, pathname) {
    const isAuth = pathname === '/api/auth/login' ||
      pathname === '/api/auth/register' ||
      pathname === '/api/auth/oauth/callback';
    const max = isAuth ? (cfg.rateMaxAuth || 10) : (cfg.rateMax || 300);
    const key = clientKey(req) + ':' + (isAuth ? 'auth' : 'api');
    const now = Date.now();
    let b = buckets.get(key);
    if (!b || now >= b.resetAt) {
      b = { count: 0, resetAt: now + windowMs };
      buckets.set(key, b);
    }
    b.count += 1;
    if (buckets.size > 10000) {
      for (const [k, v] of buckets) if (now >= v.resetAt) buckets.delete(k);
    }
    if (b.count > max) return { retryAfter: Math.max(1, Math.ceil((b.resetAt - now) / 1000)) };
    return null;
  };
}

function audit(store, action, detail, actor) {
  if (!store || !store.data) return null;
  store.data.audit = store.data.audit || [];
  const entry = {
    id: crypto.randomBytes(8).toString('hex'),
    at: new Date().toISOString(),
    actor: actor || null,
    action,
    detail: detail || {}
  };
  store.data.audit.push(entry);
  if (store.data.audit.length > 1000) store.data.audit = store.data.audit.slice(-1000);
  try { store.save(); } catch (e) { /* keep request flowing */ }
  return entry;
}

function runBackup(store, cfg) {
  cfg = cfg || {};
  const keep = cfg.backupKeep || 10;
  const dir = path.join(store.dataDir, 'backups');
  fs.mkdirSync(dir, { recursive: true });
  let dest = null;
  if (fs.existsSync(store.file)) {
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    dest = path.join(dir, 'bwe-store-' + ts + '.json');
    fs.copyFileSync(store.file, dest);
  }
  const files = fs.readdirSync(dir)
    .filter(f => f.startsWith('bwe-store-') && f.endsWith('.json'))
    .sort();
  while (files.length > keep) fs.unlinkSync(path.join(dir, files.shift()));
  return dest;
}

function startBackups(store, cfg) {
  cfg = cfg || {};
  const ms = cfg.backupIntervalMs !== undefined ? cfg.backupIntervalMs : 6 * 60 * 60 * 1000;
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const timer = setInterval(() => {
    try { runBackup(store, cfg); } catch (e) { console.error('[backup] ' + e.message); }
  }, ms);
  timer.unref();
  return timer;
}

module.exports = { configFromEnv, clientKey, createRateLimiter, audit, runBackup, startBackups };
