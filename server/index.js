'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');
const { Store } = require('./store');
const auth = require('./auth');
const ingest = require('./ingest');
const engine = require('./kpi-engine');
const connectors = require('./connectors');
const agent = require('./agent');
const autonomy = require('./autonomy');
const memory = require('./memory');
const guardrails = require('./guardrails');
const hardening = require('./hardening');

const ROOT = path.join(__dirname, '..');
const MAX_BODY = 30 * 1024 * 1024;
const STATIC_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.md': 'text/markdown; charset=utf-8'
};

function json(res, code, obj, extraHeaders) {
  const body = JSON.stringify(obj);
  res.writeHead(code, Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, extraHeaders || {}));
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error('Body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJson(req) {
  const buf = await readBody(req);
  if (!buf.length) return {};
  return JSON.parse(buf.toString('utf8'));
}

function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const file = path.normalize(path.join(ROOT, rel));
  if (!file.startsWith(ROOT)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  fs.stat(file, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': STATIC_TYPES[path.extname(file)] || 'application/octet-stream', 'Content-Length': stat.size });
    fs.createReadStream(file).pipe(res);
  });
}

function csvEscape(v) {
  return '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
}

function toCsv(rows) {
  return '\ufeff' + rows.map(r => r.map(csvEscape).join(',')).join('\n');
}

function engineCfg(cfg) {
  const out = { timeoutMs: 60000 };
  if (cfg.ollamaUrl) {
    out.url = cfg.ollamaUrl;
    out.model = cfg.ollamaModel;
  }
  if (cfg.llm && cfg.llm.baseUrl && cfg.llm.model) out.llm = cfg.llm;
  return out;
}

function publicUser(u) {
  return u ? { id: u.id, email: u.email, name: u.name, role: u.role } : null;
}

async function handleApi(req, res, url, ctx) {
  const { store, cfg } = ctx;
  const p = url.pathname;
  const method = req.method;

  if (p === '/.well-known/agent.json' && method === 'GET') {
    return json(res, 200, agent.agentCard(cfg));
  }

  const { user, token } = auth.getUser(store, req);

  if (p === '/api/agent' && method === 'POST') {
    if (!user) return json(res, 401, { error: 'Sign in required' });
    let rpc;
    try {
      rpc = await readJson(req);
    } catch (e) {
      return json(res, 400, { error: 'Invalid JSON' });
    }
    const out = await agent.handleAgentRpc(store, rpc, {
      generateDrafts: engine.generateDrafts,
      ollamaCfg: () => engineCfg(cfg)
    });
    if (out && out.result) store.save();
    return json(res, 200, out);
  }

  if (p === '/api/auth/register' && method === 'POST') {
    if (!cfg.allowRegistration) return json(res, 403, { error: 'Registration is disabled. Use an admin-created account.' });
    const body = await readJson(req);
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    const name = String(body.name || '').trim() || email.split('@')[0];
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json(res, 400, { error: 'Valid email required' });
    if (password.length < 8) return json(res, 400, { error: 'Password must be at least 8 characters' });
    if (store.data.users.some(u => u.email === email)) return json(res, 409, { error: 'Account already exists' });
    const newUser = {
      id: store.nextId('users'),
      email,
      name,
      role: store.data.users.length === 0 ? 'admin' : 'member',
      passwordHash: auth.hashPassword(password),
      createdAt: new Date().toISOString()
    };
    store.data.users.push(newUser);
    hardening.audit(store, 'user.register', { email }, email);
    const sessionToken = auth.createSession(store, newUser);
    return json(res, 201, { user: publicUser(newUser) }, { 'Set-Cookie': auth.sessionCookie(sessionToken) });
  }

  if (p === '/api/auth/login' && method === 'POST') {
    const body = await readJson(req);
    const email = String(body.email || '').trim().toLowerCase();
    const u = store.data.users.find(x => x.email === email);
    if (!u || !auth.verifyPassword(String(body.password || ''), u.passwordHash)) {
      hardening.audit(store, 'user.login_failed', { email }, email);
      return json(res, 401, { error: 'Invalid email or password' });
    }
    hardening.audit(store, 'user.login', { email }, email);
    const sessionToken = auth.createSession(store, u);
    return json(res, 200, { user: publicUser(u) }, { 'Set-Cookie': auth.sessionCookie(sessionToken) });
  }

  if (p === '/api/auth/logout' && method === 'POST') {
    auth.destroySession(store, token);
    return json(res, 200, { ok: true }, { 'Set-Cookie': auth.clearCookie() });
  }

  if (p === '/api/auth/oauth/config' && method === 'GET') {
    return json(res, 200, { enabled: Boolean(cfg.oauth && cfg.oauth.enabled), label: cfg.oauth ? cfg.oauth.label : 'OIDC' });
  }

  if (p === '/api/auth/oauth/login' && method === 'GET') {
    if (!cfg.oauth || !cfg.oauth.enabled) return json(res, 404, { error: 'OAuth login is not configured' });
    try {
      const oauth = await auth.discoverOAuth(cfg.oauth);
      const redirectUri = `${cfg.publicUrl || `http://${req.headers.host}`}/api/auth/oauth/callback`;
      const state = require('crypto').randomBytes(16).toString('hex');
      store.data.meta.oauthStates = store.data.meta.oauthStates || {};
      store.data.meta.oauthStates[state] = { redirectUri, createdAt: new Date().toISOString() };
      for (const [k, v] of Object.entries(store.data.meta.oauthStates)) {
        if (new Date(v.createdAt).getTime() < Date.now() - 10 * 60 * 1000) delete store.data.meta.oauthStates[k];
      }
      store.save();
      res.writeHead(302, { Location: auth.oauthAuthorizeUrl(oauth, state, redirectUri) });
      return res.end();
    } catch (e) {
      return json(res, 500, { error: e.message });
    }
  }

  if (p === '/api/auth/oauth/callback' && method === 'GET') {
    if (!cfg.oauth || !cfg.oauth.enabled) return json(res, 404, { error: 'OAuth login is not configured' });
    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');
    const states = store.data.meta.oauthStates || {};
    const pending = state && states[state];
    if (!code || !pending) return json(res, 400, { error: 'Invalid or expired OAuth state' });
    delete states[state];
    try {
      const oauth = await auth.discoverOAuth(cfg.oauth);
      const tokens = await auth.oauthExchangeCode(oauth, code, pending.redirectUri);
      const profile = await auth.oauthFetchUser(oauth, tokens.access_token);
      const { user } = auth.getOrCreateOAuthUser(store, profile);
      const sessionToken = auth.createSession(store, user);
      res.writeHead(302, { Location: '/', 'Set-Cookie': auth.sessionCookie(sessionToken) });
      return res.end();
    } catch (e) {
      return json(res, 401, { error: `OAuth sign-in failed: ${e.message}` });
    }
  }

  if (p === '/api/me' && method === 'GET') {
    if (!user) return json(res, 401, { error: 'Not signed in' });
    return json(res, 200, { user: publicUser(user), server: { version: '1.1.0', connectors: connectors.status(cfg.connectors), memory: memory.status(store) } });
  }

  if (!user) return json(res, 401, { error: 'Sign in required' });

  if (p === '/api/state' && method === 'GET') {
    const d = store.data;
    return json(res, 200, {
      tasks: d.tasks, shipments: d.shipments, safety: d.safety,
      compliance: d.compliance, guilds: d.guilds, updates: d.updates,
      kpis: d.kpis, documents: d.documents.map(x => ({ ...x, textContent: undefined })), drafts: d.drafts
    });
  }

  if (p === '/api/state' && method === 'PUT') {
    const body = await readJson(req);
    for (const key of ['tasks', 'shipments', 'safety', 'compliance', 'guilds', 'updates']) {
      if (Array.isArray(body[key])) store.data[key] = body[key];
    }
    store.save();
    return json(res, 200, { ok: true });
  }

  if (p === '/api/state/reset' && method === 'POST') {
    store.reset();
    hardening.audit(store, 'state.reset', {}, user ? user.email : null);
    return json(res, 200, { ok: true });
  }

  if (p === '/api/ingest' && method === 'POST') {
    const body = await readJson(req);
    const name = String(body.name || 'Untitled source').slice(0, 160);
    try {
      let extracted;
      try {
        extracted = await ingest.extractText({ filename: body.name, mime: body.mime, base64: body.base64, text: body.text });
      } catch (e) {
        if (cfg.doclingUrl && body.base64) {
          try {
            extracted = await ingest.doclingConvert({ url: cfg.doclingUrl }, { filename: body.name, base64: body.base64, mime: body.mime });
          } catch (e2) {
            throw e;
          }
        } else {
          throw e;
        }
      }
      const { text, bytes } = extracted;
      const scan = guardrails.scan(text);
      const kind = ingest.normalizeKind(body.kind) || ingest.detectKind(name, scan.maskedText);
      const doc = {
        id: `doc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
        name,
        kind,
        source: body.source || 'upload',
        mime: body.mime || null,
        textContent: scan.maskedText,
        size: bytes || Buffer.byteLength(scan.maskedText),
        guardrail: { severity: scan.severity, findings: scan.findings },
        createdAt: new Date().toISOString()
      };
      store.data.documents.unshift(doc);
      hardening.audit(store, 'document.ingest', { documentId: doc.id, name: doc.name, kind: doc.kind, size: doc.size, guardrail: scan.severity }, user.email);
      if (scan.severity !== 'clean') {
        store.data.updates.unshift({
          author: 'Guardrails', initials: 'GR',
          text: `${guardrails.label(scan.severity)}: ${name} (${scan.findings.map(f => `${f.type} x${f.count}`).join(', ')})`,
          time: new Date().toISOString().slice(0, 20),
          channel: 'Compliance'
        });
      }
      store.save();
      return json(res, 201, { document: { id: doc.id, name: doc.name, kind: doc.kind, size: doc.size, guardrail: doc.guardrail, createdAt: doc.createdAt } });
    } catch (e) {
      return json(res, 400, { error: e.message });
    }
  }

  if (p === '/api/ingest/url' && method === 'POST') {
    const body = await readJson(req);
    try {
      const fetched = await ingest.fetchUrlText(body.url);
      const scan = guardrails.scan(fetched.text);
      const name = String(body.name || fetched.finalUrl).slice(0, 160);
      const kind = ingest.normalizeKind(body.kind) || ingest.detectKind(name, scan.maskedText);
      const doc = {
        id: `doc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
        name,
        kind,
        source: 'url',
        sourceUrl: fetched.finalUrl,
        mime: fetched.mime,
        textContent: scan.maskedText,
        size: fetched.bytes,
        guardrail: { severity: scan.severity, findings: scan.findings },
        createdAt: new Date().toISOString()
      };
      store.data.documents.unshift(doc);
      hardening.audit(store, 'document.ingest_url', { documentId: doc.id, name: doc.name, url: fetched.finalUrl, guardrail: scan.severity }, user.email);
      store.save();
      return json(res, 201, { document: { id: doc.id, name: doc.name, kind: doc.kind, size: doc.size, guardrail: doc.guardrail, createdAt: doc.createdAt } });
    } catch (e) {
      return json(res, 400, { error: e.message });
    }
  }

  if (p === '/api/memory' && method === 'GET') {
    const q = url.searchParams.get('q') || '';
    const items = q ? memory.recall(store, q, { limit: 10 }) : store.data.memories.filter(m => !m.supersededBy).slice(0, 50);
    return json(res, 200, { memories: items, stats: memory.status(store) });
  }

  if (p === '/api/memory' && method === 'POST') {
    const body = await readJson(req);
    try {
      const { memory: item, confirmed } = memory.remember(store, { content: body.content, kind: body.kind, source: 'ui' });
      hardening.audit(store, 'memory.' + (confirmed ? 'confirm' : 'add'), { memoryId: item.id, kind: item.kind }, user.email);
      return json(res, confirmed ? 200 : 201, { memory: item, confirmed });
    } catch (e) {
      return json(res, 400, { error: e.message });
    }
  }

  const memMatch = method === 'DELETE' ? p.match(/^\/api\/memory\/([\w-]+)$/) : null;
  if (memMatch) {
    const ok = memory.forget(store, memMatch[1]);
    if (ok) hardening.audit(store, 'memory.delete', { memoryId: memMatch[1] }, user.email);
    return ok ? json(res, 200, { ok: true }) : json(res, 404, { error: 'Memory not found' });
  }

  let m;

  if ((m = p.match(/^\/api\/documents\/([\w-]+)\/drafts$/)) && method === 'POST') {
    const doc = store.data.documents.find(d => d.id === m[1]);
    if (!doc) return json(res, 404, { error: 'Document not found' });
    const { drafts, engine: usedEngine } = await engine.generateDrafts(store, doc, engineCfg(cfg));
    store.save();
    return json(res, 201, { drafts, engine: usedEngine });
  }

  if ((m = p.match(/^\/api\/documents\/([\w-]+)$/)) && method === 'DELETE') {
    const idx = store.data.documents.findIndex(d => d.id === m[1]);
    if (idx < 0) return json(res, 404, { error: 'Document not found' });
    store.data.documents.splice(idx, 1);
    store.save();
    return json(res, 200, { ok: true });
  }

  if ((m = p.match(/^\/api\/drafts\/([\w-]+)\/(approve|reject)$/)) && method === 'POST') {
    const d = store.data.drafts.find(x => x.id === m[1]);
    if (!d) return json(res, 404, { error: 'Draft not found' });
    if (m[2] === 'approve') {
      d.status = 'approved';
      d.reviewedAt = new Date().toISOString();
      store.data.kpis.unshift({
        id: `kpi-${Date.now().toString(36)}`,
        name: d.name,
        description: d.description,
        target: d.target,
        unit: d.unit,
        source: d.docName,
        value: '',
        approvedAt: d.reviewedAt
      });
    } else {
      d.status = 'rejected';
      d.reviewedAt = new Date().toISOString();
      try {
        memory.remember(store, {
          content: `Rejected draft "${d.name}" from ${d.docName}; avoid similar non-measurable KPIs for this source.`,
          kind: 'correction',
          source: 'review'
        });
      } catch (e) { /* memory capture is best-effort */ }
    }
    hardening.audit(store, `draft.${m[2]}`, { draftId: d.id, name: d.name, docName: d.docName }, user.email);
    store.save();
    return json(res, 200, { draft: d });
  }

  if ((m = p.match(/^\/api\/drafts\/([\w-]+)$/)) && method === 'PATCH') {
    const d = store.data.drafts.find(x => x.id === m[1]);
    if (!d) return json(res, 404, { error: 'Draft not found' });
    const body = await readJson(req);
    for (const key of ['name', 'description', 'target', 'unit']) {
      if (typeof body[key] === 'string') d[key] = body[key].slice(0, 400);
    }
    store.save();
    return json(res, 200, { draft: d });
  }

  if (p === '/api/autonomy' && method === 'GET') {
    return json(res, 200, autonomy.status(cfg.autonomy, store.data.meta));
  }

  if (p === '/api/autonomy/run' && method === 'POST') {
    const record = await autonomy.runCycle(store, cfg.autonomy);
    return json(res, 200, record);
  }

  if (p === '/api/connectors' && method === 'GET') {
    return json(res, 200, connectors.status(cfg.connectors));
  }

  if (p === '/api/connectors/pull' && method === 'POST') {
    const results = await connectors.pullAll(store, cfg.connectors);
    return json(res, 200, results);
  }

  if (p === '/api/export/kpis.csv' && method === 'GET') {
    const rows = [['KPI', 'Description', 'Target', 'Unit', 'Source', 'Approved at'],
      ...store.data.kpis.map(k => [k.name, k.description, k.target, k.unit, k.source, k.approvedAt])];
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="bharat-workplace-kpis.csv"' });
    return res.end(toCsv(rows));
  }

  if (p === '/api/overview' && method === 'GET') {
    return json(res, 200, { summary: engine.summarize(store), connectors: connectors.status(cfg.connectors), user: publicUser(user) });
  }

  return json(res, 404, { error: `No route: ${method} ${p}` });
}

function createServer(cfg) {
  const store = new Store(cfg.dataDir);
  store.load();
  const ctx = { store, cfg };
  const limiter = hardening.createRateLimiter(cfg.hardening || {});

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const pathname = decodeURIComponent(url.pathname);
    Promise.resolve().then(async () => {
      if (pathname.startsWith('/api/') || pathname === '/.well-known/agent.json') {
        const limited = pathname.startsWith('/api/') ? limiter(req, pathname) : null;
        if (limited) return json(res, 429, { error: 'Too many requests' }, { 'Retry-After': String(limited.retryAfter) });
        if ((req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH' || req.method === 'DELETE') && !auth.sameOrigin(req)) {
          return json(res, 403, { error: 'Cross-origin request rejected' });
        }
        await handleApi(req, res, url, ctx);
      } else {
        serveStatic(req, res, pathname);
      }
    }).catch(err => {
      if (!res.headersSent) json(res, 500, { error: err.message || 'Server error' });
      else res.end();
    });
  });

  server.connectorTimer = null;
  server.backupTimer = hardening.startBackups(store, cfg.hardening || {});
  server.startConnectors = () => {
    const intervalMs = cfg.connectorIntervalMs || 60000;
    server.connectorTimer = setInterval(() => {
      connectors.pullAll(store, cfg.connectors).then(r => {
        for (const [k, v] of Object.entries(r)) {
          if (v && v.error) console.error(`[connector:${k}] ${v.error}`);
        }
      }).catch(() => {});
    }, intervalMs);
    server.connectorTimer.unref();
  };
  server.stopConnectors = () => {
    if (server.connectorTimer) clearInterval(server.connectorTimer);
    if (server.backupTimer) clearInterval(server.backupTimer);
    autonomy.stopLoop(cfg.autonomy);
  };
  server.store = store;
  return server;
}

function configFromEnv(env) {
  return {
    port: Number(env.BWE_PORT || 8787),
    host: env.BWE_HOST || '127.0.0.1',
    dataDir: env.BWE_DATA_DIR || path.join(ROOT, 'data'),
    allowRegistration: env.BWE_ALLOW_REGISTRATION !== 'false',
    ollamaUrl: env.OLLAMA_URL || '',
    ollamaModel: env.OLLAMA_MODEL || 'llama3.2',
    llm: {
      baseUrl: env.LLM_BASE_URL || '',
      apiKey: env.LLM_API_KEY || '',
      model: env.LLM_MODEL || ''
    },
    doclingUrl: env.DOCLING_URL || '',
    connectorIntervalMs: Number(env.BWE_CONNECTOR_INTERVAL_MS || 60000),
    publicUrl: env.BWE_PUBLIC_URL || '',
    connectors: connectors.configFromEnv(env),
    oauth: auth.oauthConfigFromEnv(env),
    autonomy: autonomy.configFromEnv(env),
    hardening: hardening.configFromEnv(env)
  };
}

if (require.main === module) {
  const cfg = configFromEnv(process.env);
  const server = createServer(cfg);
  server.listen(cfg.port, cfg.host, () => {
    console.log(`Bharat Workplace Engine listening on http://${cfg.host}:${cfg.port}`);
    console.log(`Data dir: ${cfg.dataDir}`);
    console.log(`Ollama: ${cfg.ollamaUrl ? cfg.ollamaUrl + ' (' + cfg.ollamaModel + ')' : 'not configured (heuristic extractor active)'}`);
    console.log(`OpenAI-compatible LLM: ${cfg.llm.baseUrl ? cfg.llm.baseUrl + ' (' + (cfg.llm.model || 'unset model') + ')' : 'not configured'}`);
    console.log(`Docling conversion: ${cfg.doclingUrl || 'not configured (built-in extractors only)'}`);
    console.log(`OAuth SSO: ${cfg.oauth && cfg.oauth.enabled ? 'enabled (' + cfg.oauth.label + ')' : 'disabled (email + password)'}`);
    const cs = connectors.status(cfg.connectors);
    console.log(`Connectors — matrix: ${cs.matrix.configured ? 'on' : 'off'}, chatwoot: ${cs.chatwoot.configured ? 'on' : 'off'}, mattermost: ${cs.mattermost.configured ? 'on' : 'off'}, silverbullet: ${cs.silverbullet.configured ? 'on' : 'off'}, rss: ${cs.rss.configured ? cs.rss.feeds + ' feeds' : 'off'}`);
    console.log(`Autonomy: ${cfg.autonomy.enabled ? 'on (every ' + Math.round(cfg.autonomy.intervalMs / 1000) + 's, approval-gated)' : 'off'}${cfg.autonomy.webhookUrl ? ' · webhook: ' + cfg.autonomy.webhookUrl : ''}`);
    const h = cfg.hardening;
    console.log(`Hardening: rate limit ${h.rateMax}/min api, ${h.rateMaxAuth}/min auth · backups every ${Math.round(h.backupIntervalMs / 60000)}min (keep ${h.backupKeep})`);
    server.startConnectors();
    if (cfg.autonomy.enabled) {
      autonomy.startLoop(server.store, cfg.autonomy);
    }
  });
}

module.exports = { createServer, configFromEnv };
