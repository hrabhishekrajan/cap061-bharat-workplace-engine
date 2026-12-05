'use strict';

const KINDS = ['fact', 'preference', 'decision', 'correction'];
const MAX_MEMORIES = 500;

function id() {
  return `mem-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function tokens(text) {
  return String(text).toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(t => t.length > 2);
}

function normalizeContent(text) {
  return tokens(text).join(' ');
}

function overlap(a, b) {
  const sa = new Set(tokens(a));
  const sb = new Set(tokens(b));
  if (!sa.size || !sb.size) return 0;
  let hits = 0;
  for (const t of sa) if (sb.has(t)) hits++;
  return hits / Math.min(sa.size, sb.size);
}

function ensureCollection(store) {
  if (!Array.isArray(store.data.memories)) store.data.memories = [];
  return store.data.memories;
}

function remember(store, { content, kind, source, importance }) {
  const text = String(content || '').trim().slice(0, 400);
  if (!text) throw new Error('Memory content is required');
  const col = ensureCollection(store);
  const k = KINDS.includes(kind) ? kind : 'fact';
  const normalized = normalizeContent(text);

  const existing = col.find(m => !m.supersededBy && normalizeContent(m.content) === normalized);
  const now = new Date().toISOString();
  if (existing) {
    existing.strength = (existing.strength || 1) + 1;
    existing.lastSeenAt = now;
    existing.kind = k;
    store.save();
    return { memory: existing, confirmed: true };
  }

  if (k === 'correction') {
    for (const m of col) {
      if (!m.supersededBy && overlap(m.content, text) >= 0.7) m.supersededBy = 'pending';
    }
  }

  const memory = {
    id: id(),
    kind: k,
    content: text,
    source: source || 'manual',
    importance: Number.isFinite(importance) ? importance : 1,
    strength: 1,
    createdAt: now,
    lastSeenAt: now,
    lastAccessedAt: null,
    supersededBy: null
  };
  col.unshift(memory);
  while (col.length > MAX_MEMORIES) {
    const candidates = col.filter(m => !m.supersededBy);
    if (candidates.length <= MAX_MEMORIES) break;
    candidates.sort((a, b) => (a.importance - b.importance) || (a.strength - b.strength) || (a.lastSeenAt < b.lastSeenAt ? -1 : 1));
    const weakest = candidates[0];
    const idx = col.indexOf(weakest);
    col.splice(idx, 1);
  }
  store.save();
  return { memory, confirmed: false };
}

function recall(store, query, { limit = 5 } = {}) {
  const col = ensureCollection(store);
  const active = col.filter(m => !m.supersededBy);
  const qTokens = new Set(tokens(query || ''));
  const now = Date.now();
  const scored = active.map(m => {
    let score = (m.importance || 1) * 0.5 + Math.min(m.strength || 1, 5) * 0.2;
    const mTokens = tokens(m.content);
    let hits = 0;
    for (const t of mTokens) if (qTokens.has(t)) hits++;
    if (qTokens.size) score += (hits / Math.max(1, mTokens.length)) * 2;
    const ageDays = (now - new Date(m.lastSeenAt || m.createdAt).getTime()) / 86400000;
    score += Math.max(0, 1 - ageDays / 90);
    return { memory: m, score, hits };
  }).filter(x => (qTokens.size === 0 || x.hits > 0) && x.score > 0.5);
  scored.sort((a, b) => b.score - a.score);
  const top = scored.slice(0, limit).map(x => x.memory);
  if (top.length) {
    for (const m of top) m.lastAccessedAt = new Date().toISOString();
    store.save();
  }
  return top;
}

function captureFromText(store, text, source) {
  const captured = [];
  const re = /(?:^|\n)\s*(?:please\s+)?remember(?:\s+(?:that|this))?\s*[:\-]\s*(.+)/gi;
  let m;
  const input = String(text || '');
  while ((m = re.exec(input))) {
    const content = m[1].trim();
    if (content.length < 3) continue;
    const kind = /prefer|likes?\s|always\s+use|wants?\s/i.test(content) ? 'preference' : 'fact';
    const { memory } = remember(store, { content, kind, source: source || 'agent' });
    captured.push(memory);
  }
  return captured;
}

function forget(store, memoryId) {
  const col = ensureCollection(store);
  const idx = col.findIndex(m => m.id === memoryId);
  if (idx < 0) return false;
  col.splice(idx, 1);
  store.save();
  return true;
}

function status(store) {
  const col = ensureCollection(store);
  return { total: col.length, active: col.filter(m => !m.supersededBy).length };
}

module.exports = { KINDS, remember, recall, captureFromText, forget, status, overlap, normalizeContent };
