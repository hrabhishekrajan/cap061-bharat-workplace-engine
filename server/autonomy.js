'use strict';
const { pullAll } = require('./connectors');
const { generateDrafts, summarize } = require('./kpi-engine');

function id(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function timeLabel() {
  return new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
}

function initialsOf(name) {
  return String(name || '??').split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();
}

async function emitEvent(cfg, event, payload) {
  if (!cfg.webhookUrl) return;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    await fetch(cfg.webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({ engine: 'bharat-workplace-engine', event, at: new Date().toISOString(), ...payload })
    });
    clearTimeout(timer);
  } catch (e) {
    return;
  }
}

async function pullConnectors(store, cfg) {
  const results = await pullAll(store, cfg.connectors);
  return results;
}

async function autoDraftUndrafted(store, cfg) {
  const undrafted = store.data.documents.filter(doc =>
    doc.textContent && doc.textContent.trim() &&
    !store.data.drafts.some(d => d.documentId === doc.id)
  );
  const results = [];
  for (const doc of undrafted.slice(0, 5)) {
    try {
      const { drafts, engine } = await generateDrafts(store, doc, cfg.ollamaCfg());
      results.push({ document: doc.name, drafts: drafts.length, engine });
    } catch (e) {
      results.push({ document: doc.name, error: e.message });
    }
  }
  if (results.some(r => r.drafts)) {
    await emitEvent(cfg, 'drafts.auto_generated', { drafts: results });
  }
  return results;
}

async function attentionScan(store, cfg) {
  const overdue = store.data.tasks.filter(t => /overdue/i.test(t.due || '') && t.status !== 'Completed');
  const pendingDrafts = store.data.drafts.filter(d => d.status === 'draft');
  const delayed = store.data.shipments.filter(s => s.status === 'Delayed');
  const reviewControls = store.data.compliance.filter(c => c.status === 'Review');
  const openSafety = store.data.safety.filter(s => s.status !== 'Resolved');

  if (!overdue.length && !pendingDrafts.length && !delayed.length && !reviewControls.length && !openSafety.length) {
    return { attention: 0 };
  }

  const parts = [];
  if (overdue.length) parts.push(`${overdue.length} overdue task${overdue.length === 1 ? '' : 's'}`);
  if (pendingDrafts.length) parts.push(`${pendingDrafts.length} KPI draft${pendingDrafts.length === 1 ? '' : 's'} awaiting review`);
  if (delayed.length) parts.push(`${delayed.length} delayed shipment${delayed.length === 1 ? '' : 's'}`);
  if (reviewControls.length) parts.push(`${reviewControls.length} control${reviewControls.length === 1 ? '' : 's'} in review`);
  if (openSafety.length) parts.push(`${openSafety.length} open safety action${openSafety.length === 1 ? '' : 's'}`);

  const brief = `Autonomous scan: ${parts.join(', ')}. Review in the dashboard; nothing was published without approval.`;
  store.data.updates.unshift({
    author: 'Engine Autonomy',
    initials: 'EA',
    text: brief,
    time: timeLabel(),
    channel: 'Engine'
  });
  if (store.data.updates.length > 400) store.data.updates.length = 400;
  await emitEvent(cfg, 'attention.scan', { items: parts });
  return { attention: parts.length, brief };
}

async function runCycle(store, cfg) {
  const startedAt = new Date().toISOString();
  const steps = {};
  try {
    steps.connectors = await pullConnectors(store, cfg);
  } catch (e) {
    steps.connectors = { error: e.message };
  }
  try {
    steps.autoDrafts = await autoDraftUndrafted(store, cfg);
  } catch (e) {
    steps.autoDrafts = { error: e.message };
  }
  try {
    steps.attention = await attentionScan(store, cfg);
  } catch (e) {
    steps.attention = { error: e.message };
  }
  const record = {
    startedAt,
    finishedAt: new Date().toISOString(),
    ok: !Object.values(steps).some(s => s && s.error),
    steps,
    snapshot: summarize(store)
  };
  store.data.meta = store.data.meta || {};
  store.data.meta.autonomy = { lastRun: record, enabled: true, intervalMs: cfg.intervalMs, runs: ((store.data.meta.autonomy && store.data.meta.autonomy.runs) || 0) + 1 };
  store.save();
  return record;
}

function startLoop(store, cfg) {
  if (cfg.timer) return cfg;
  cfg.timer = setInterval(() => {
    runCycle(store, cfg).then(record => {
      if (!record.ok) {
        for (const step of Object.values(record.steps)) {
          if (step && step.error) console.error(`[autonomy] ${step.error}`);
        }
      }
    }).catch(() => {});
  }, cfg.intervalMs);
  cfg.timer.unref();
  return cfg;
}

function stopLoop(cfg) {
  if (cfg.timer) clearInterval(cfg.timer);
  cfg.timer = null;
  return cfg;
}

function configFromEnv(env) {
  const enabled = (env.BWE_AUTONOMY || 'on') !== 'off';
  return {
    enabled,
    intervalMs: Number(env.BWE_AUTONOMY_INTERVAL_MS || 900000),
    webhookUrl: env.BWE_WEBHOOK_URL || '',
    ollamaCfg: () => (env.OLLAMA_URL ? { url: env.OLLAMA_URL, model: env.OLLAMA_MODEL || 'llama3.2', timeoutMs: 60000 } : null),
    connectors: require('./connectors').configFromEnv(env),
    timer: null
  };
}

function status(cfg, meta) {
  return {
    enabled: cfg.enabled,
    intervalMs: cfg.intervalMs,
    running: Boolean(cfg.timer),
    runs: (meta && meta.autonomy && meta.autonomy.runs) || 0,
    lastRun: (meta && meta.autonomy && meta.autonomy.lastRun) || null,
    webhookConfigured: Boolean(cfg.webhookUrl)
  };
}

module.exports = { runCycle, startLoop, stopLoop, configFromEnv, status, attentionScan, autoDraftUndrafted };
