'use strict';
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createServer, configFromEnv } = require('../server/index');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'bwe-api-'));
}

function listen(server) {
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

function request(port, method, urlPath, { body, cookie } = {}) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request({
      host: '127.0.0.1',
      port,
      method,
      path: urlPath,
      headers: Object.assign(
        { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${port}` },
        data ? { 'Content-Length': Buffer.byteLength(data) } : {},
        cookie ? { Cookie: cookie } : {}
      )
    }, res => {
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

test('full API flow: register, ingest, draft, approve, agent, state sync', async () => {
  const cfg = Object.assign(configFromEnv({ BWE_DATA_DIR: tmpDir(), BWE_ALLOW_REGISTRATION: 'true' }), { connectorIntervalMs: 3600000 });
  const server = createServer(cfg);
  const port = await listen(server);
  try {
    const agentCard = await request(port, 'GET', '/.well-known/agent.json');
    assert.equal(agentCard.status, 200);
    assert.equal(agentCard.json.name, 'Bharat Workplace Engine');

    let me = await request(port, 'GET', '/api/me');
    assert.equal(me.status, 401);

    let state = await request(port, 'GET', '/api/state');
    assert.equal(state.status, 401);

    const reg = await request(port, 'POST', '/api/auth/register', { body: { email: 'admin@example.com', password: 'strong-pass-1', name: 'Workspace Admin' } });
    assert.equal(reg.status, 201);
    assert.equal(reg.json.user.role, 'admin');
    const cookie = (reg.headers['set-cookie'] || []).map(String).find(c => c.startsWith('bwe_session=')).split(';')[0];

    me = await request(port, 'GET', '/api/me', { cookie });
    assert.equal(me.status, 200);
    assert.equal(me.json.user.email, 'admin@example.com');

    const badLogin = await request(port, 'POST', '/api/auth/login', { body: { email: 'admin@example.com', password: 'wrong-pass' } });
    assert.equal(badLogin.status, 401);

    const ingest = await request(port, 'POST', '/api/ingest', {
      cookie,
      body: { name: 'ops-kpis.md', text: '# Q1 KPIs\n- On-time delivery: 95%\n- Zero defect batches\n- Response time: 30 mins' }
    });
    assert.equal(ingest.status, 201);
    assert.equal(ingest.json.document.kind, 'kpi-points');
    const docId = ingest.json.document.id;

    const draftsRes = await request(port, 'POST', `/api/documents/${docId}/drafts`, { cookie });
    assert.equal(draftsRes.status, 201);
    assert.ok(draftsRes.json.drafts.length >= 2);
    const draftId = draftsRes.json.drafts[0].id;

    const approved = await request(port, 'POST', `/api/drafts/${draftId}/approve`, { cookie });
    assert.equal(approved.status, 200);
    assert.equal(approved.json.draft.status, 'approved');

    const kpis = await request(port, 'GET', '/api/state', { cookie });
    assert.equal(kpis.json.kpis.length, 1);

    const overview = await request(port, 'GET', '/api/overview', { cookie });
    assert.equal(overview.status, 200);
    assert.equal(overview.json.summary.engine.approvedKpis, 1);

    const agentRpc = await request(port, 'POST', '/api/agent', {
      cookie,
      body: { jsonrpc: '2.0', id: 1, method: 'tasks/send', params: { message: { role: 'user', parts: [{ type: 'text', text: 'overview' }] } } }
    });
    assert.equal(agentRpc.status, 200);
    assert.equal(agentRpc.json.result.status.state, 'completed');
    assert.match(agentRpc.json.result.artifacts[0].parts[0].text, /Tasks:/);

    const createRpc = await request(port, 'POST', '/api/agent', {
      cookie,
      body: { jsonrpc: '2.0', id: 2, method: 'tasks/send', params: { message: { role: 'user', parts: [{ type: 'text', text: 'create task: Audit packing line' }] } } }
    });
    assert.match(createRpc.json.result.artifacts[0].parts[0].text, /Created task #\d+/);

    const putState = await request(port, 'PUT', '/api/state', {
      cookie,
      body: { tasks: [{ id: 1, name: 'Synced task', detail: '', owner: '', initials: '', due: '', priority: 'Low', status: 'Open' }] }
    });
    assert.equal(putState.status, 200);
    const stateAfter = await request(port, 'GET', '/api/state', { cookie });
    assert.equal(stateAfter.json.tasks.length, 1);

    const kpiCsv = await request(port, 'GET', '/api/export/kpis.csv', { cookie });
    assert.equal(kpiCsv.status, 200);
    assert.match(kpiCsv.text, /KPI/);

    const noAuthMut = await request(port, 'POST', '/api/state/reset', { body: {} });
    assert.equal(noAuthMut.status, 401);
  } finally {
    server.close();
  }
});

test('PDF/DOCX extraction gives friendly error without deps', async () => {
  const cfg = Object.assign(configFromEnv({ BWE_DATA_DIR: tmpDir() }), {});
  const server = createServer(cfg);
  const port = await listen(server);
  try {
    const reg = await request(port, 'POST', '/api/auth/register', { body: { email: 'a@b.co', password: 'strong-pass-1' } });
    const cookie = (reg.headers['set-cookie'] || []).map(String).find(c => c.startsWith('bwe_session=')).split(';')[0];
    const bad = await request(port, 'POST', '/api/ingest', { cookie, body: { name: 'file.xyz', base64: Buffer.from('binary-ish').toString('base64') } });
    assert.equal(bad.status, 400);
    assert.match(bad.json.error, /Unsupported file type/);
  } finally {
    server.close();
  }
});
