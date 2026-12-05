'use strict';
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createServer, configFromEnv } = require('../server/index');
const hardening = require('../server/hardening');

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function listen(server) {
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

function request(port, method, urlPath, { body, cookie } = {}) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const headers = { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${port}` };
    if (data) headers['Content-Length'] = Buffer.byteLength(data);
    if (cookie) headers.Cookie = cookie;
    const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers }, res => {
      let buf = '';
      res.on('data', c => buf += c);
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(buf); } catch (e) {}
        resolve({ status: res.statusCode, headers: res.headers, json, text: buf });
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

function fakeReq(ip) {
  return { socket: { remoteAddress: ip } };
}

test('rate limiter: auth bucket blocks after rateMaxAuth within window and reports Retry-After', () => {
  const limiter = hardening.createRateLimiter({ rateWindowMs: 60000, rateMax: 500, rateMaxAuth: 3 });
  for (let i = 0; i < 3; i++) {
    assert.strictEqual(limiter(fakeReq('10.1.1.1'), '/api/auth/login'), null);
  }
  const limited = limiter(fakeReq('10.1.1.1'), '/api/auth/login');
  assert.ok(limited && limited.retryAfter >= 1 && limited.retryAfter <= 60);
  assert.ok(limiter(fakeReq('10.1.1.1'), '/api/auth/register'), 'register shares the auth bucket');
  assert.strictEqual(limiter(fakeReq('10.2.2.2'), '/api/auth/login'), null, 'other IP is independent');
});

test('rate limiter: api bucket independent of auth bucket and window resets', async () => {
  const limiter = hardening.createRateLimiter({ rateWindowMs: 30, rateMax: 2, rateMaxAuth: 500 });
  assert.strictEqual(limiter(fakeReq('10.3.3.3'), '/api/state'), null);
  assert.strictEqual(limiter(fakeReq('10.3.3.3'), '/api/state'), null);
  assert.ok(limiter(fakeReq('10.3.3.3'), '/api/state').retryAfter >= 1);
  assert.strictEqual(limiter(fakeReq('10.3.3.3'), '/api/auth/login'), null, 'auth bucket untouched');
  await new Promise(r => setTimeout(r, 40));
  assert.strictEqual(limiter(fakeReq('10.3.3.3'), '/api/state'), null, 'window expired, refilled');
});

test('rate limiter: buckets are per server instance', () => {
  const a = hardening.createRateLimiter({ rateWindowMs: 60000, rateMaxAuth: 1, rateMax: 1 });
  const b = hardening.createRateLimiter({ rateWindowMs: 60000, rateMaxAuth: 1, rateMax: 1 });
  a(fakeReq('10.4.4.4'), '/api/auth/login');
  assert.ok(a(fakeReq('10.4.4.4'), '/api/auth/login'));
  assert.strictEqual(b(fakeReq('10.4.4.4'), '/api/auth/login'), null);
});

test('server returns 429 with Retry-After when auth rate limit exceeded', async () => {
  const dir = tmpDir('bwe-hard-');
  const cfg = configFromEnv({ BWE_DATA_DIR: dir, BWE_RATE_MAX_AUTH: '2', BWE_RATE_MAX: '1000' });
  const server = createServer(cfg);
  const port = await listen(server);
  try {
    const r1 = await request(port, 'POST', '/api/auth/login', { body: { email: 'nobody@example.com', password: 'wrongpass' } });
    assert.strictEqual(r1.status, 401);
    const r2 = await request(port, 'POST', '/api/auth/login', { body: { email: 'nobody@example.com', password: 'wrongpass' } });
    assert.strictEqual(r2.status, 401);
    const r3 = await request(port, 'POST', '/api/auth/login', { body: { email: 'nobody@example.com', password: 'wrongpass' } });
    assert.strictEqual(r3.status, 429);
    assert.ok(Number(r3.headers['retry-after']) >= 1);
    assert.strictEqual(r3.json.error, 'Too many requests');
    const r4 = await request(port, 'GET', '/api/state');
    assert.strictEqual(r4.status, 401, 'api bucket unaffected by auth limiter');
  } finally {
    server.close();
    server.stopConnectors();
  }
});

test('audit log records register, login, login_failed with actor and is capped', async () => {
  const dir = tmpDir('bwe-hard-');
  const cfg = configFromEnv({ BWE_DATA_DIR: dir, BWE_RATE_MAX_AUTH: '100' });
  const server = createServer(cfg);
  const port = await listen(server);
  try {
    const reg = await request(port, 'POST', '/api/auth/register', { body: { email: 'aud@example.com', password: 'strongpass1', name: 'Aud' } });
    assert.strictEqual(reg.status, 201);
    const bad = await request(port, 'POST', '/api/auth/login', { body: { email: 'aud@example.com', password: 'wrongpass1' } });
    assert.strictEqual(bad.status, 401);
    const good = await request(port, 'POST', '/api/auth/login', { body: { email: 'aud@example.com', password: 'strongpass1' } });
    assert.strictEqual(good.status, 200);

    const actions = server.store.data.audit.map(a => a.action);
    assert.ok(actions.includes('user.register'));
    assert.ok(actions.includes('user.login_failed'));
    assert.ok(actions.includes('user.login'));
    const loginEntry = server.store.data.audit.find(a => a.action === 'user.login');
    assert.strictEqual(loginEntry.actor, 'aud@example.com');
    assert.ok(loginEntry.at && loginEntry.id);

    for (let i = 0; i < 1200; i++) hardening.audit(server.store, 'bulk', { i });
    assert.strictEqual(server.store.data.audit.length, 1000);
    assert.strictEqual(server.store.data.audit[999].action, 'bulk');
  } finally {
    server.close();
    server.stopConnectors();
  }
});

test('audit persists across store reload and ingest creates an audit entry', async () => {
  const dir = tmpDir('bwe-hard-');
  const cfg = configFromEnv({ BWE_DATA_DIR: dir });
  const server = createServer(cfg);
  const port = await listen(server);
  try {
    const reg = await request(port, 'POST', '/api/auth/register', { body: { email: 'ing@example.com', password: 'strongpass1' } });
    const cookie = reg.headers['set-cookie'][0].split(';')[0];
    const ing = await request(port, 'POST', '/api/ingest', { body: { name: 'audit-notes.txt', text: 'Increase verified on-time shipments to 96 percent', kind: 'kpi' }, cookie });
    assert.strictEqual(ing.status, 201);
    const entry = server.store.data.audit.find(a => a.action === 'document.ingest');
    assert.ok(entry, 'ingest audited');
    assert.strictEqual(entry.actor, 'ing@example.com');
    assert.strictEqual(entry.detail.name, 'audit-notes.txt');
  } finally {
    server.close();
    server.stopConnectors();
  }

  const { Store } = require('../server/store');
  const reloaded = new Store(dir);
  reloaded.load();
  assert.ok(Array.isArray(reloaded.data.audit) && reloaded.data.audit.length >= 2, 'audit survives restart');
});

test('backups: runBackup rotates copies and prunes to backupKeep', () => {
  const dir = tmpDir('bwe-hard-');
  const { Store } = require('../server/store');
  const store = new Store(dir);
  store.load();
  store.save();

  const cfg = { backupKeep: 2 };
  const first = hardening.runBackup(store, cfg);
  assert.ok(first && fs.existsSync(first));
  assert.strictEqual(fs.readFileSync(first, 'utf8'), fs.readFileSync(store.file, 'utf8'));

  for (let i = 0; i < 4; i++) {
    store.save();
    hardening.runBackup(store, cfg);
    const count = fs.readdirSync(path.join(dir, 'backups')).length;
    assert.ok(count <= 2, `pruned to backupKeep (saw ${count})`);
  }
  const left = fs.readdirSync(path.join(dir, 'backups'));
  assert.strictEqual(left.length, 2, 'exactly backupKeep files remain');
  assert.ok(left.every(f => f.startsWith('bwe-store-') && f.endsWith('.json')));
});

test('backups: runBackup is a no-op when the store file does not exist', () => {
  const dir = tmpDir('bwe-hard-');
  const { Store } = require('../server/store');
  const store = new Store(dir);
  store.load();
  fs.unlinkSync(store.file);
  const out = hardening.runBackup(store, { backupKeep: 3 });
  assert.strictEqual(out, null);
  assert.strictEqual(fs.readdirSync(path.join(dir, 'backups')).length, 0);
});

test('startBackups: non-positive interval disables the timer', () => {
  const dir = tmpDir('bwe-hard-');
  const { Store } = require('../server/store');
  const store = new Store(dir);
  store.load();
  assert.strictEqual(hardening.startBackups(store, { backupIntervalMs: 0 }), null);
  assert.strictEqual(hardening.startBackups(store, { backupIntervalMs: -5 }), null);
});

test('server boots a recurring backup timer and stopConnectors clears it', async () => {
  const dir = tmpDir('bwe-hard-');
  const cfg = configFromEnv({ BWE_DATA_DIR: dir, BWE_BACKUP_INTERVAL_MS: '60000' });
  const server = createServer(cfg);
  assert.ok(server.backupTimer, 'backup timer started');
  server.stopConnectors();
  assert.strictEqual(server.backupTimer._destroyed, true, 'timer cleared');
  server.close();
});

test('hardening configFromEnv parses all knobs with sane defaults', () => {
  const c = hardening.configFromEnv({});
  assert.strictEqual(c.rateWindowMs, 60000);
  assert.strictEqual(c.rateMax, 300);
  assert.strictEqual(c.rateMaxAuth, 10);
  assert.strictEqual(c.backupIntervalMs, 6 * 60 * 60 * 1000);
  assert.strictEqual(c.backupKeep, 10);
  const o = hardening.configFromEnv({
    BWE_RATE_WINDOW_MS: '30000', BWE_RATE_MAX: '50', BWE_RATE_MAX_AUTH: '5',
    BWE_BACKUP_INTERVAL_MS: '3600000', BWE_BACKUP_KEEP: '3'
  });
  assert.deepStrictEqual(o, { rateWindowMs: 30000, rateMax: 50, rateMaxAuth: 5, backupIntervalMs: 3600000, backupKeep: 3 });
});
