'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

function mcpRpc(child, msg) {
  return new Promise((resolve, reject) => {
    const onData = d => {
      const lines = String(d).split('\n').filter(Boolean);
      for (const line of lines) {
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
    setTimeout(() => reject(new Error('MCP timeout for ' + msg.method)), 10000);
  });
}

test('MCP server handshake, tool listing and task tool call', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bwe-mcp-'));
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'mcp-server.js')], {
    env: Object.assign({}, process.env, { BWE_DATA_DIR: dataDir }),
    stdio: ['pipe', 'pipe', 'pipe']
  });
  try {
    const init = await mcpRpc(child, { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    assert.equal(init.result.protocolVersion, '2024-11-05');
    assert.equal(init.result.serverInfo.name, 'bharat-workplace-engine');

    const tools = await mcpRpc(child, { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    const names = tools.result.tools.map(t => t.name);
    assert.ok(names.includes('create_task'));
    assert.ok(names.includes('ingest_document'));
    assert.ok(names.includes('generate_kpi_drafts'));
    assert.ok(names.includes('approve_draft'));

    const created = await mcpRpc(child, {
      jsonrpc: '2.0', id: 3, method: 'tools/call',
      params: { name: 'create_task', arguments: { name: 'MCP smoke task', priority: 'High' } }
    });
    assert.match(created.result.content[0].text, /Created task #\d+: MCP smoke task/);

    const ingested = await mcpRpc(child, {
      jsonrpc: '2.0', id: 4, method: 'tools/call',
      params: { name: 'ingest_document', arguments: { name: 'kpis.md', text: '- On-time delivery: 95%' } }
    });
    assert.match(ingested.result.content[0].text, /Ingested document/);

    const overview = await mcpRpc(child, { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'get_overview', arguments: {} } });
    const overviewData = JSON.parse(overview.result.content[0].text);
    assert.equal(overviewData.engine.documents, 1);
    assert.ok(overviewData.tasks.total >= 1);
  } finally {
    child.kill();
  }
});
