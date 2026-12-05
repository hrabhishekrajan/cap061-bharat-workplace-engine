'use strict';
const { parseWhatsAppExport, parseBulletPoints, parseHeadings, stripMarkdown } = require('./ingest');
const llm = require('./llm');

function id(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function pct(n, d) {
  return d ? Math.round((n / d) * 1000) / 10 : 0;
}

function draft(store, doc, fields) {
  return {
    id: id('draft'),
    documentId: doc.id,
    docName: doc.name,
    docKind: doc.kind,
    source: doc.source || 'upload',
    status: 'draft',
    engine: 'heuristic-v1',
    createdAt: new Date().toISOString(),
    name: fields.name,
    description: fields.description || '',
    target: fields.target != null ? String(fields.target) : '',
    unit: fields.unit || '',
    evidence: fields.evidence || ''
  };
}

function fromKpiPoints(store, doc, text) {
  const points = parseBulletPoints(text);
  const out = [];
  for (const p of points) {
    const m = p.match(/^(.{3,140}?)\s*(?:[:\-–]\s*)?(?:(?:target|goal)\s*[:\-]?\s*)?(\d+(?:\.\d+)?\s*(?:%|hrs?|hours?|days?|ms|mins?|minutes?|units?|x)?)$/i);
    if (m) {
      out.push(draft(store, doc, { name: m[1].trim(), target: m[2].trim(), unit: /%/.test(m[2]) ? '%' : '', description: 'Declared KPI point from source document' }));
    } else {
      out.push(draft(store, doc, { name: p.slice(0, 140), description: 'Declared KPI point from source document' }));
    }
  }
  return out;
}

function fromJd(store, doc, text) {
  const bullets = parseBulletPoints(text);
  const heads = parseHeadings(text);
  const responsibilities = bullets.filter(b => /^(own|drive|manage|lead|deliver|ensure|build|maintain|coordinate|monitor|improve|reduce|increase|report|support|design|implement)/i.test(b));
  const out = [];
  for (const r of responsibilities.slice(0, 12)) {
    out.push(draft(store, doc, {
      name: r.length > 120 ? r.slice(0, 117) + '…' : r,
      description: `Responsibility extracted from job description${heads.length ? ` (${heads[0]})` : ''}`
    }));
  }
  out.push(draft(store, doc, {
    name: 'JD responsibility coverage',
    description: `Share of ${responsibilities.length || bullets.length} documented responsibilities with an owning KPI tracked in the workspace`,
    target: '100', unit: '%'
  }));
  return out;
}

const POSITIVE = /\b(passed|completed|resolved|delivered|on time|0 defects|zero defects|100%|achieved|closed|compliant|acknowledged)\b/i;
const NEGATIVE = /\b(delayed|incident|injury|hazard|breach|failed|overdue|defect|blocked|escalat)/i;

function fromChat(store, doc, text) {
  const messages = parseWhatsAppExport(text);
  const flat = messages.length ? messages.map(m => `${m.sender}: ${m.text}`) : [text];
  const senders = new Set(messages.map(m => m.sender));
  const positives = flat.filter(t => POSITIVE.test(t));
  const negatives = flat.filter(t => NEGATIVE.test(t));
  const metricMentions = flat.filter(t => /\d+\s*(%|units|hrs|hours|days|defects|orders|shipments|tickets|cartons)/i.test(t));
  const out = [];
  if (messages.length) {
    out.push(draft(store, doc, {
      name: 'Chat reporting participation',
      description: `Distinct contributors reporting in ${doc.name} (${messages.length} messages)`,
      target: Math.max(3, senders.size + 2), unit: 'people'
    }));
    out.push(draft(store, doc, {
      name: 'Update volume captured from chat',
      description: `${messages.length} operational updates ingested from ${doc.source || 'chat export'}`,
      target: '', unit: 'updates/period'
    }));
  }
  if (metricMentions.length) {
    out.push(draft(store, doc, {
      name: 'Quantified metric mentions',
      description: `${metricMentions.length} messages contain measurable values, e.g. "${stripMarkdown(metricMentions[0]).slice(0, 110)}"`,
      target: '', unit: 'mentions/period'
    }));
  }
  if (positives.length + negatives.length) {
    out.push(draft(store, doc, {
      name: 'Positive operational signal share',
      description: `${positives.length} positive vs ${negatives.length} negative-signal messages in the ingested chat`,
      target: '80', unit: '%'
    }));
  }
  if (!out.length) {
    out.push(draft(store, doc, {
      name: 'Ingested source activity',
      description: 'Generic activity KPI placeholder; refine after reviewing the source text',
      target: '', unit: ''
    }));
  }
  return out;
}

function fromDocument(store, doc, text) {
  const heads = parseHeadings(text);
  const words = stripMarkdown(text).split(/\s+/).filter(Boolean).length;
  const bullets = parseBulletPoints(text);
  const out = [];
  for (const h of heads.slice(0, 6)) {
    out.push(draft(store, doc, { name: `Coverage: ${h}`, description: `Track progress against the "${h}" section of ${doc.name}`, target: '100', unit: '%' }));
  }
  if (bullets.length) {
    out.push(draft(store, doc, { name: 'Document action-point completion', description: `${bullets.length} action points detected in ${doc.name}`, target: '100', unit: '%' }));
  }
  if (!out.length) {
    out.push(draft(store, doc, { name: `Review progress: ${doc.name}`, description: `Ingested ${words} words from ${doc.source || 'upload'}; define the measurable outcome for this document`, target: '100', unit: '%' }));
  }
  return out;
}

function heuristicDrafts(store, doc, text) {
  switch (doc.kind) {
    case 'kpi-points': return fromKpiPoints(store, doc, text);
    case 'jd': return fromJd(store, doc, text);
    case 'chat': return fromChat(store, doc, text);
    default: return fromDocument(store, doc, text);
  }
}

const OLLAMA_PROMPT = `You are a KPI engineer. From the source material below, extract 3 to 8 measurable KPIs for an operations workspace.
Respond with ONLY a JSON array. Each item: {"name": string (<=100 chars), "description": string, "target": string (number or empty), "unit": string (%, count, hrs, ...)}.
Source material:
`;

async function ollamaDrafts(store, doc, text, cfg) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), cfg.timeoutMs || 60000);
  try {
    const res = await fetch(cfg.url.replace(/\/$/, '') + '/api/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({ model: cfg.model, prompt: OLLAMA_PROMPT + String(text).slice(0, 6000), stream: false, format: 'json' })
    });
    if (!res.ok) throw new Error(`Ollama responded ${res.status}`);
    const body = await res.json();
    const parsed = JSON.parse(body.response);
    const items = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.kpis) ? parsed.kpis : null);
    if (!items || !items.length) throw new Error('Ollama returned no KPIs');
    return items.slice(0, 10).map(item => ({
      id: id('draft'),
      documentId: doc.id,
      docName: doc.name,
      docKind: doc.kind,
      source: doc.source || 'upload',
      status: 'draft',
      engine: `ollama:${cfg.model}`,
      createdAt: new Date().toISOString(),
      name: String(item.name || 'Untitled KPI').slice(0, 140),
      description: String(item.description || '').slice(0, 300),
      target: item.target != null ? String(item.target) : '',
      unit: String(item.unit || '').slice(0, 30),
      evidence: ''
    }));
  } finally {
    clearTimeout(timer);
  }
}

async function openAiDrafts(store, doc, text, cfg) {
  const content = await llm.chatComplete(cfg, [
    { role: 'system', content: OLLAMA_PROMPT },
    { role: 'user', content: String(text).slice(0, 6000) }
  ], { timeoutMs: cfg.timeoutMs || 60000 });
  const parsed = llm.extractJson(content);
  const items = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.kpis) ? parsed.kpis : null);
  if (!items || !items.length) throw new Error('LLM returned no KPIs');
  return items.slice(0, 10).map(item => ({
    id: id('draft'),
    documentId: doc.id,
    docName: doc.name,
    docKind: doc.kind,
    source: doc.source || 'upload',
    status: 'draft',
    engine: `llm:${cfg.model}`,
    createdAt: new Date().toISOString(),
    name: String(item.name || 'Untitled KPI').slice(0, 140),
    description: String(item.description || '').slice(0, 300),
    target: item.target != null ? String(item.target) : '',
    unit: String(item.unit || '').slice(0, 30),
    evidence: ''
  }));
}

async function generateDrafts(store, doc, cfg) {
  const text = doc.textContent || '';
  if (cfg && cfg.url) {
    try {
      const drafts = await ollamaDrafts(store, doc, text, cfg);
      store.data.drafts.unshift(...drafts);
      return { drafts, engine: `ollama:${cfg.model}` };
    } catch (e) {
      store.data.meta = store.data.meta || {};
      store.data.meta.lastEngineError = `Ollama fallback: ${e.message}`;
    }
  }
  if (cfg && cfg.llm && cfg.llm.baseUrl && cfg.llm.model) {
    try {
      const drafts = await openAiDrafts(store, doc, text, cfg.llm);
      store.data.drafts.unshift(...drafts);
      return { drafts, engine: `llm:${cfg.llm.model}` };
    } catch (e) {
      store.data.meta = store.data.meta || {};
      store.data.meta.lastEngineError = `LLM fallback: ${e.message}`;
    }
  }
  const drafts = heuristicDrafts(store, doc, text);
  store.data.drafts.unshift(...drafts);
  return { drafts, engine: 'heuristic-v1' };
}

function summarize(store) {
  const d = store.data;
  return {
    tasks: {
      total: d.tasks.length,
      open: d.tasks.filter(t => t.status === 'Open').length,
      inProgress: d.tasks.filter(t => t.status === 'In progress').length,
      review: d.tasks.filter(t => t.status === 'Review').length,
      completed: d.tasks.filter(t => t.status === 'Completed').length,
      completionRate: pct(d.tasks.filter(t => t.status === 'Completed').length, d.tasks.length)
    },
    compliance: {
      total: d.compliance.length,
      inReview: d.compliance.filter(c => c.status === 'Review').length,
      avgCoverage: (() => {
        const vals = d.compliance.map(c => parseFloat(c.coverage)).filter(Number.isFinite);
        return vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length * 10) / 10 : 0;
      })()
    },
    logistics: {
      total: d.shipments.length,
      inTransit: d.shipments.filter(s => s.status === 'In transit').length,
      delayed: d.shipments.filter(s => s.status === 'Delayed').length,
      delivered: d.shipments.filter(s => s.status === 'Delivered').length
    },
    safety: {
      total: d.safety.length,
      open: d.safety.filter(s => s.status !== 'Resolved').length,
      resolved: d.safety.filter(s => s.status === 'Resolved').length
    },
    engine: {
      documents: d.documents.length,
      drafts: d.drafts.length,
      pendingDrafts: d.drafts.filter(x => x.status === 'draft').length,
      approvedKpis: d.kpis.length
    }
  };
}

module.exports = { generateDrafts, heuristicDrafts, summarize, parseWhatsAppExport };
