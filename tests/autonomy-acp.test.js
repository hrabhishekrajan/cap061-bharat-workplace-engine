'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Store } = require('../server/store');
const autonomy = require('../server/autonomy');

function tmpStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bwe-aut-'));
  const store = new Store(dir);
  store.load();
  return store;
}

function autonomyCfg(env) {
  return autonomy.configFromEnv(Object.assign({ BWE_AUTONOMY_INTERVAL_MS: '3600000' }, env));
}

test('autonomy cycle: connector skips, auto-drafts undrafted docs, attention scan writes feed entry', async () => {
  const store = tmpStore();
  const cfg = autonomyCfg({});
  store.data.documents.unshift({
    id: 'doc-auto-1',
    name: 'kpis.md',
    kind: 'kpi-points',
    source: 'upload',
    textContent: '- On-time delivery: 95%\n- Zero defect batches',
    size: 48,
    createdAt: new Date().toISOString()
  });
  store.save();

  const record = await autonomy.runCycle(store, cfg);
  assert.equal(record.ok, true);
  assert.ok(record.steps.autoDrafts.length >= 1);
  assert.ok(record.steps.autoDrafts[0].drafts >= 2);
  assert.match(record.steps.autoDrafts[0].engine, /^heuristic|ollama/);

  assert.equal(store.data.meta.autonomy.runs, 1);
  assert.ok(record.snapshot.engine.pendingDrafts >= 2);

  const second = await autonomy.runCycle(store, cfg);
  assert.equal(second.steps.autoDrafts.length, 0, 'no re-drafting for already-drafted documents');
});

test('attention scan lists overdue work and is approval-gated', async () => {
  const store = tmpStore();
  const cfg = autonomyCfg({});
  store.data.tasks.push({ id: 50, name: 'Overdue thing', detail: '', owner: '', initials: '', due: 'Overdue · 1 Nov', priority: 'High', status: 'Open' });
  store.save();
  const result = await autonomy.attentionScan(store, cfg);
  assert.equal(result.attention >= 1, true);
  const feed = store.data.updates[0];
  assert.equal(feed.author, 'Engine Autonomy');
  assert.match(feed.text, /nothing was published without approval/);
});

test('status reflects loop state', () => {
  const cfg = autonomyCfg({});
  const meta = { autonomy: { runs: 3, lastRun: { startedAt: 'x' } } };
  const st = autonomy.status(cfg, meta);
  assert.equal(st.runs, 3);
  assert.equal(st.running, false);
  assert.equal(st.enabled, true);
});

function acpRpc(child, msg) {
  return new Promise((resolve, reject) => {
    const onData = d => {
      for (const line of String(d).split('\n').filter(Boolean)) {
        try {
          const parsed = JSON.parse(line);
          if (parsed.id === msg.id) {
            child.stdout.off('data', onData);
            resolve(parsed);
            return;
          }
        } catch (e) {}
      }
    };
    child.stdout.on('data', onData);
    child.stdin.write(JSON.stringify(msg) + '\n');
    setTimeout(() => reject(new Error('ACP timeout for ' + msg.method)), 10000);
  });
}

test('ACP agent: initialize, session/new, prompt turn with streamed chunks', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bwe-acp-'));
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'acp-agent.js')], {
    env: Object.assign({}, process.env, { BWE_DATA_DIR: dataDir }),
    stdio: ['pipe', 'pipe', 'pipe']
  });
  try {
    const init = await acpRpc(child, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: {} } });
    assert.equal(init.result.protocolVersion, 1);
    assert.equal(init.result.agentInfo.name, 'bharat-workplace-engine');

    const newSession = await acpRpc(child, { jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd: dataDir, mcpServers: [] } });
    const sessionId = newSession.result.sessionId;
    assert.match(sessionId, /^bwe-session-/);

    const chunks = [];
    const collector = d => {
      for (const line of String(d).split('\n').filter(Boolean)) {
        try {
          const m = JSON.parse(line);
          if (m.method === 'session/update' && m.params.update.sessionUpdate === 'agent_message_chunk') {
            chunks.push(m.params.update.content.text);
          }
        } catch (e) {}
      }
    };
    child.stdout.on('data', collector);
    const prompt = await acpRpc(child, {
      jsonrpc: '2.0', id: 3, method: 'session/prompt',
      params: { sessionId, prompt: [{ type: 'text', text: 'create task: ACP integration check' }] }
    });
    child.stdout.off('data', collector);
    assert.equal(prompt.result.stopReason, 'end_turn');
    const reply = chunks.join('');
    assert.match(reply, /Created task #\d+: ACP integration check/);
  } finally {
    child.kill();
  }
});
