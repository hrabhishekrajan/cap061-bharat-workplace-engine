#!/usr/bin/env node
'use strict';
const readline = require('readline');
const path = require('path');
const { Store } = require('./store');
const { handleInstruction } = require('./agent');
const { generateDrafts } = require('./kpi-engine');

const dataDir = process.env.BWE_DATA_DIR || path.join(process.cwd(), 'data');
const store = new Store(dataDir);
store.load();

function ollamaCfg() {
  return process.env.OLLAMA_URL ? { url: process.env.OLLAMA_URL, model: process.env.OLLAMA_MODEL || 'llama3.2', timeoutMs: 60000 } : null;
}

const AGENT_INFO = { name: 'bharat-workplace-engine', title: 'Bharat Workplace Engine', version: '1.0.0' };
const PROTOCOL_VERSION = 1;

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

function emitUpdate(sessionId, update) {
  send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update } });
}

async function chunkText(sessionId, text) {
  const CHUNK = 400;
  for (let i = 0; i < text.length; i += CHUNK) {
    emitUpdate(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: text.slice(i, i + CHUNK) } });
    await new Promise(r => setTimeout(r, 5));
  }
}

const sessions = new Map();
let nextSessionId = 1;

async function promptTurn(sessionId, prompt) {
  const text = (prompt || [])
    .map(block => (block && block.type === 'text' ? block.text : block && block.text ? `[${block.type}]` : ''))
    .join('\n')
    .trim();
  emitUpdate(sessionId, { sessionUpdate: 'started' });
  const reply = await handleInstruction(store, text, { generateDrafts, ollamaCfg });
  await chunkText(sessionId, reply);
  emitUpdate(sessionId, { sessionUpdate: 'done' });
  return { stopReason: 'end_turn' };
}

async function handleMessage(msg) {
  switch (msg.method) {
    case 'initialize':
      return {
        id: msg.id,
        result: {
          protocolVersion: PROTOCOL_VERSION,
          agentInfo: AGENT_INFO,
          agentCapabilities: {
            loadSession: false,
            promptCapabilities: { audio: false, embeddedContext: false, image: true }
          },
          authMethods: []
        }
      };
    case 'session/new': {
      const sessionId = 'bwe-session-' + nextSessionId++;
      sessions.set(sessionId, { cwd: (msg.params && msg.params.cwd) || process.cwd(), createdAt: new Date().toISOString() });
      return { id: msg.id, result: { sessionId, modes: { currentModeId: 'workspace-ops', availableModes: [{ id: 'workspace-ops', name: 'Workspace operations', description: 'Overviews, task creation, KPI drafting and review' }] } } };
    }
    case 'session/prompt': {
      const sessionId = msg.params && msg.params.sessionId;
      if (!sessions.has(sessionId)) {
        return { id: msg.id, error: { code: -32002, message: `Unknown session: ${sessionId}` } };
      }
      const result = await promptTurn(sessionId, msg.params.prompt);
      return { id: msg.id, result };
    }
    case 'session/cancel':
      return null;
    case 'session/unload':
    case 'session/list':
      return { id: msg.id, result: { sessions: Array.from(sessions.entries()).map(([id, s]) => ({ sessionId: id, cwd: s.cwd, createdAt: s.createdAt })), nextCursor: null } };
    default:
      if (String(msg.method || '').startsWith('session/') || String(msg.method || '').startsWith('fs/')) {
        return { id: msg.id, error: { code: -32601, message: `Method not supported: ${msg.method}` } };
      }
      return null;
  }
  return null;
}

const rl = readline.createInterface({ input: process.stdin, terminal: false });
rl.on('line', line => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch (e) {
    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    return;
  }
  handleMessage(msg).then(out => {
    if (out) send(out);
  }).catch(err => {
    if (msg && msg.id != null) send({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: err.message } });
  });
});
rl.on('close', () => process.exit(0));
