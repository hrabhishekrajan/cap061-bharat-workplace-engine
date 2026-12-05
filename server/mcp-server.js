#!/usr/bin/env node
'use strict';
const readline = require('readline');
const path = require('path');
const { Store } = require('./store');
const { generateDrafts, summarize } = require('./kpi-engine');
const { extractText, detectKind } = require('./ingest');
const memory = require('./memory');

const dataDir = process.env.BWE_DATA_DIR || path.join(process.cwd(), 'data');
const store = new Store(dataDir);
store.load();

function ollamaCfg() {
  return process.env.OLLAMA_URL ? { url: process.env.OLLAMA_URL, model: process.env.OLLAMA_MODEL || 'llama3.2', timeoutMs: 60000 } : null;
}

const TOOLS = [
  {
    name: 'get_overview',
    description: 'Summarize the workspace: tasks, compliance, logistics, safety and KPI engine stats.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'list_tasks',
    description: 'List work items with status.',
    inputSchema: { type: 'object', properties: { status: { type: 'string', description: 'Optional filter: Open, In progress, Review, Completed' } }, additionalProperties: false }
  },
  {
    name: 'create_task',
    description: 'Create a work item.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        owner: { type: 'string', description: 'Defaults to Unassigned' },
        priority: { type: 'string', enum: ['High', 'Medium', 'Low'] },
        due: { type: 'string' }
      },
      required: ['name'],
      additionalProperties: false
    }
  },
  {
    name: 'update_task_status',
    description: 'Set the status of a work item.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'number' }, status: { type: 'string', enum: ['Open', 'In progress', 'Review', 'Completed'] } },
      required: ['id', 'status'],
      additionalProperties: false
    }
  },
  {
    name: 'ingest_document',
    description: 'Ingest a text source (JD, KPI points, chat export, markdown notes) into the engine.',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string' }, text: { type: 'string' }, kind: { type: 'string', enum: ['chat', 'jd', 'kpi-points', 'document'] } },
      required: ['name', 'text'],
      additionalProperties: false
    }
  },
  {
    name: 'generate_kpi_drafts',
    description: 'Draft KPIs from an ingested document (uses Ollama when configured, heuristic extractor otherwise).',
    inputSchema: { type: 'object', properties: { documentId: { type: 'string' } }, required: ['documentId'], additionalProperties: false }
  },
  {
    name: 'list_drafts',
    description: 'List KPI drafts, optionally filtered by status (draft/approved/rejected).',
    inputSchema: { type: 'object', properties: { status: { type: 'string' } }, additionalProperties: false }
  },
  {
    name: 'approve_draft',
    description: 'Approve a KPI draft so it becomes a tracked workspace KPI.',
    inputSchema: { type: 'object', properties: { draftId: { type: 'string' } }, required: ['draftId'], additionalProperties: false }
  },
  {
    name: 'remember',
    description: 'Store a durable workspace memory (fact, preference, decision or correction).',
    inputSchema: {
      type: 'object',
      properties: {
        content: { type: 'string' },
        kind: { type: 'string', enum: ['fact', 'preference', 'decision', 'correction'] }
      },
      required: ['content'],
      additionalProperties: false
    }
  },
  {
    name: 'recall',
    description: 'Retrieve the most relevant workspace memories for a query.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'number' } }, additionalProperties: false }
  }
];

function snapshot() {
  store.reload();
}

function callTool(name, args) {
  snapshot();
  const a = args || {};
  switch (name) {
    case 'get_overview':
      return { content: [{ type: 'text', text: JSON.stringify(summarize(store), null, 2) }] };
    case 'list_tasks': {
      let tasks = store.data.tasks;
      if (a.status) tasks = tasks.filter(t => t.status === a.status);
      return { content: [{ type: 'text', text: tasks.map(t => `#${t.id} [${t.status}] ${t.name} — ${t.owner}`).join('\n') || 'No tasks.' }] };
    }
    case 'create_task': {
      const t = {
        id: store.nextId('tasks'),
        name: String(a.name).slice(0, 160),
        detail: 'Created via MCP',
        owner: a.owner || 'Unassigned',
        initials: String(a.owner || 'NA').split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase(),
        due: a.due || 'To be scheduled',
        priority: ['High', 'Medium', 'Low'].includes(a.priority) ? a.priority : 'Medium',
        status: 'Open'
      };
      store.data.tasks.unshift(t);
      store.save();
      return { content: [{ type: 'text', text: `Created task #${t.id}: ${t.name}` }] };
    }
    case 'update_task_status': {
      const t = store.data.tasks.find(x => x.id === Number(a.id));
      if (!t) throw new Error(`No task with id ${a.id}`);
      t.status = a.status;
      store.save();
      return { content: [{ type: 'text', text: `Task #${t.id} moved to ${t.status}` }] };
    }
    case 'ingest_document': {
      const text = String(a.text || '');
      if (!text.trim()) throw new Error('text is required');
      const doc = {
        id: `doc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
        name: String(a.name || 'MCP submission').slice(0, 160),
        kind: a.kind || detectKind(a.name || '', text),
        source: 'mcp',
        mime: 'text/plain',
        textContent: text,
        size: Buffer.byteLength(text),
        createdAt: new Date().toISOString()
      };
      store.data.documents.unshift(doc);
      store.save();
      return { content: [{ type: 'text', text: `Ingested document ${doc.id} (${doc.kind}, ${doc.size} bytes).` }] };
    }
    case 'generate_kpi_drafts': {
      const doc = store.data.documents.find(d => d.id === a.documentId);
      if (!doc) throw new Error(`No document with id ${a.documentId}`);
      return generateDrafts(store, doc, ollamaCfg()).then(({ drafts, engine }) => {
        store.save();
        return { content: [{ type: 'text', text: `${drafts.length} drafts generated via ${engine}:\n` + drafts.map(d => `${d.id}: ${d.name}${d.target ? ` (target ${d.target}${d.unit || ''})` : ''}`).join('\n') }] };
      });
    }
    case 'list_drafts': {
      let drafts = store.data.drafts;
      if (a.status) drafts = drafts.filter(d => d.status === a.status);
      return { content: [{ type: 'text', text: drafts.map(d => `${d.id} [${d.status}] ${d.name}${d.target ? ` (target ${d.target}${d.unit || ''})` : ''} — from ${d.docName}`).join('\n') || 'No drafts.' }] };
    }
    case 'approve_draft': {
      const d = store.data.drafts.find(x => x.id === a.draftId);
      if (!d) throw new Error(`No draft with id ${a.draftId}`);
      d.status = 'approved';
      store.data.kpis.unshift({
        id: `kpi-${Date.now().toString(36)}`,
        name: d.name,
        description: d.description,
        target: d.target,
        unit: d.unit,
        source: d.docName,
        value: '',
        approvedAt: new Date().toISOString()
      });
      store.save();
      return { content: [{ type: 'text', text: `Draft ${d.id} approved as workspace KPI: ${d.name}` }] };
    }
    case 'remember': {
      const { memory: item, confirmed } = memory.remember(store, { content: a.content, kind: a.kind, source: 'mcp' });
      return { content: [{ type: 'text', text: `${confirmed ? 'Confirmed existing memory' : 'Stored new memory'} ${item.id} (${item.kind}): ${item.content}` }] };
    }
    case 'recall': {
      const items = memory.recall(store, a.query || '', { limit: a.limit || 5 });
      return { content: [{ type: 'text', text: items.map(x => `${x.id} [${x.kind}] ${x.content}`).join('\n') || 'No matching memories.' }] };
    }
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

const serverInfo = { name: 'bharat-workplace-engine', version: '1.0.0' };

async function handleMessage(msg) {
  if (msg.method === 'initialize') {
    return { id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo } };
  }
  if (msg.method === 'ping') {
    return { id: msg.id, result: {} };
  }
  if (msg.method === 'tools/list') {
    return { id: msg.id, result: { tools: TOOLS } };
  }
  if (msg.method === 'tools/call') {
    try {
      const result = await callTool(msg.params.name, msg.params.arguments);
      return { id: msg.id, result };
    } catch (e) {
      return { id: msg.id, result: { isError: true, content: [{ type: 'text', text: e.message }] } };
    }
  }
  if (msg.method === 'notifications/initialized' || String(msg.method || '').startsWith('notifications/')) {
    return null;
  }
  return { id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } };
}

const rl = readline.createInterface({ input: process.stdin, terminal: false });
rl.on('line', line => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch (e) {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n');
    return;
  }
  handleMessage(msg).then(out => {
    if (out) process.stdout.write(JSON.stringify(out) + '\n');
  }).catch(err => {
    if (msg && msg.id != null) {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: err.message } }) + '\n');
    }
  });
});
rl.on('close', () => process.exit(0));
