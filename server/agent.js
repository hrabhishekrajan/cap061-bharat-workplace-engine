'use strict';
const { summarize } = require('./kpi-engine');
const memory = require('./memory');

function agentCard(cfg) {
  return {
    name: 'Bharat Workplace Engine',
    description: 'Sovereign operations workspace agent: workspace overviews, task creation, document ingestion and KPI drafting (heuristic or Ollama-backed).',
    protocolVersion: '0.2.5',
    version: '1.0.0',
    url: `${cfg.publicUrl || 'http://localhost:' + (cfg.port || 8787)}/api/agent`,
    capabilities: { streaming: false, stateTransitionHistory: false },
    defaultInputModes: ['text'],
    defaultOutputModes: ['text'],
    skills: [
      { id: 'workspace_overview', name: 'Workspace overview', description: 'Summarize tasks, compliance, logistics, safety and engine stats.', tags: ['kpi', 'overview'] },
      { id: 'create_task', name: 'Create task', description: 'Create a work item. Input: task title text.', tags: ['tasks'] },
      { id: 'generate_kpis', name: 'Generate KPI drafts', description: 'Ingest a text/source and draft KPIs from it. Input: text content.', tags: ['kpi', 'ingest'] },
      { id: 'list_drafts', name: 'List KPI drafts', description: 'List pending KPI drafts with ids for approval.', tags: ['kpi'] }
    ]
  };
}

function textPart(text) {
  return { role: 'agent', parts: [{ type: 'text', text: String(text) }] };
}

async function handleInstruction(store, text, deps) {
  const lower = text.toLowerCase();
  if (!text) {
    return 'Send an instruction such as: "overview", "create task: <title>", "draft kpis: <paste text>", "remember: <fact>" or "list drafts".';
  }
  const remembered = memory.captureFromText(store, text, 'agent');
  if (remembered.length && /^remember/i.test(lower.trim())) {
    store.save();
    return `Remembered ${remembered.length} item(s): ${remembered.map(m => m.content).join(' | ')}`;
  }
  if (/^overview|status|summary|kpi summary/.test(lower)) {
    const s = summarize(store);
    const memories = memory.recall(store, text, { limit: 3 });
    return `Tasks: ${s.tasks.completed}/${s.tasks.total} completed (${s.tasks.completionRate}%). Compliance: ${s.compliance.total} controls, ${s.compliance.inReview} in review, avg coverage ${s.compliance.avgCoverage}%. Logistics: ${s.logistics.inTransit} in transit, ${s.logistics.delayed} delayed. Safety: ${s.safety.open} open actions. Engine: ${s.engine.documents} documents, ${s.engine.pendingDrafts} pending drafts, ${s.engine.approvedKpis} approved KPIs.${memories.length ? `\nWorking memory: ${memories.map(m => m.content).join(' | ')}` : ''}`;
  }
  if (/^draft kpis?:|^ingest:/.test(lower)) {
    const content = text.replace(/^draft kpis?:|^ingest:/i, '').trim();
    const memories = memory.recall(store, content, { limit: 3 });
    const withContext = memories.length
      ? `${content}\n\nWorkspace context (reviewer preferences and prior corrections):\n${memories.map(m => `- ${m.content}`).join('\n')}`
      : content;
    const doc = {
      id: `doc-${Date.now().toString(36)}`,
      name: 'Agent submission ' + new Date().toISOString().slice(0, 16),
      kind: /job description|responsibilit|requirement/i.test(content) ? 'jd' : 'kpi-points',
      source: 'agent',
      textContent: withContext,
      size: withContext.length,
      createdAt: new Date().toISOString()
    };
    store.data.documents.unshift(doc);
    const { drafts, engine } = await deps.generateDrafts(store, doc, deps.ollamaCfg());
    store.save();
    return `Created ${drafts.length} KPI drafts from the submission using ${engine}. Draft ids: ${drafts.map(d => d.id).join(', ')}.`;
  }
  if (/^list drafts?/.test(lower)) {
    const pending = store.data.drafts.filter(d => d.status === 'draft');
    return pending.length
      ? pending.slice(0, 15).map(d => `${d.id}: ${d.name}${d.target ? ` (target ${d.target}${d.unit || ''})` : ''} [from ${d.docName}]`).join('\n')
      : 'No pending drafts.';
  }
  if (/^create task:|^task:/.test(lower)) {
    const title = text.replace(/^create task:|^task:/i, '').trim();
    if (!title) return 'Provide a task title, e.g. "create task: Audit packing line".';
    const t = {
      id: store.nextId('tasks'),
      name: title.slice(0, 160),
      detail: 'Created via agent',
      owner: 'Unassigned',
      initials: 'NA',
      due: 'To be scheduled',
      priority: 'Medium',
      status: 'Open'
    };
    store.data.tasks.unshift(t);
    store.save();
    return `Created task #${t.id}: ${t.name}`;
  }
  return 'Unknown instruction. Try: overview | create task: <title> | draft kpis: <text> | remember: <fact> | list drafts';
}

async function handleAgentRpc(store, rpc, deps) {
  const method = rpc.method;
  if (method === 'tasks/send') {
    const params = rpc.params || {};
    const parts = (params.message && params.message.parts) || [];
    const text = parts.filter(p => p.type === 'text').map(p => p.text).join('\n').trim();
    const reply = await handleInstruction(store, text, deps);
    return { id: rpc.id, result: { id: 'agent-task-' + Date.now().toString(36), status: { state: 'completed' }, artifacts: [textPart(reply)] } };
  }
  return { id: rpc.id, error: { code: -32601, message: `Method not supported: ${method}` } };
}

module.exports = { agentCard, handleAgentRpc, handleInstruction };
