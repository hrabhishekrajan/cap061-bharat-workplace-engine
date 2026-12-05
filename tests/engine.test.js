'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { detectKind, parseWhatsAppExport, parseBulletPoints, parseHeadings, looksLikeWhatsApp } = require('../server/ingest');
const { heuristicDrafts } = require('../server/kpi-engine');
const { Store } = require('../server/store');
const fs = require('fs');
const os = require('os');
const path = require('path');

function tmpStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bwe-test-'));
  const store = new Store(dir);
  store.load();
  return store;
}

const WA_SAMPLE = [
  '04/12/2026, 10:15 - Priya: Batch 402 passed quality check with 0 defects',
  '04/12/2026, 10:16 - Arjun: PPE spot check completed, 100% compliance',
  '04/12/2026, 10:20 - Neha: Shipment SHP-24081 delayed by 2 days',
  'continued detail line'
].join('\n');

test('detects WhatsApp chat exports', () => {
  assert.equal(looksLikeWhatsApp(WA_SAMPLE), true);
  assert.equal(detectKind('chat.txt', WA_SAMPLE), 'chat');
});

test('parses WhatsApp export messages with continuations', () => {
  const msgs = parseWhatsAppExport(WA_SAMPLE);
  assert.equal(msgs.length, 3);
  assert.equal(msgs[0].sender, 'Priya');
  assert.equal(msgs[2].text, 'Shipment SHP-24081 delayed by 2 days\ncontinued detail line');
});

test('detects job descriptions and kpi-point lists', () => {
  const jd = 'Role: Operations Lead\nKey responsibilities:\n- Own weekly production planning and reporting\n- Manage vendor quality reviews';
  assert.equal(detectKind('pm-role.md', jd), 'jd');
  const kpis = '# KPIs\n- On-time delivery: 95%\n- Defect rate target: 0.5%';
  assert.equal(detectKind('q1-kpis.md', kpis), 'kpi-points');
});

test('parses bullets and headings', () => {
  const md = '# Title\n- first point\n* second point\n1. third point\n## Sub';
  assert.deepEqual(parseBulletPoints(md), ['first point', 'second point', 'third point']);
  assert.deepEqual(parseHeadings(md), ['Title', 'Sub']);
});

test('heuristic engine drafts KPIs from kpi-points documents', () => {
  const store = tmpStore();
  const doc = { id: 'doc-1', name: 'kpis.md', kind: 'kpi-points', textContent: '- On-time delivery: 95%\n- Defect rate: 0.5%\n- Safety walkthroughs weekly' };
  const drafts = heuristicDrafts(store, doc, doc.textContent);
  assert.ok(drafts.length >= 3);
  assert.equal(drafts[0].name, 'On-time delivery');
  assert.equal(drafts[0].target, '95%');
  assert.equal(drafts[0].status, 'draft');
  assert.equal(drafts[0].engine, 'heuristic-v1');
});

test('heuristic engine drafts KPIs from chat exports', () => {
  const store = tmpStore();
  const doc = { id: 'doc-2', name: 'chat.txt', kind: 'chat', source: 'upload', textContent: WA_SAMPLE };
  const drafts = heuristicDrafts(store, doc, doc.textContent);
  const names = drafts.map(d => d.name);
  assert.ok(names.includes('Chat reporting participation'));
  assert.ok(names.includes('Positive operational signal share'));
});

test('heuristic engine drafts responsibility coverage from JDs', () => {
  const store = tmpStore();
  const doc = { id: 'doc-3', name: 'jd.md', kind: 'jd', textContent: 'Responsibilities:\n- Own weekly production planning\n- Manage vendor quality reviews\nRequirements:\n- 5 years experience' };
  const drafts = heuristicDrafts(store, doc, doc.textContent);
  assert.ok(drafts.some(d => d.name === 'JD responsibility coverage'));
  assert.ok(drafts.length >= 3);
});

test('store persists and resets atomically', () => {
  const store = tmpStore();
  store.data.tasks.push({ id: 99, name: 'temp', detail: '', owner: '', initials: '', due: '', priority: 'Low', status: 'Open' });
  store.save();
  const reloaded = new Store(store.dataDir);
  reloaded.load();
  assert.ok(reloaded.data.tasks.some(t => t.id === 99));
  reloaded.reset();
  assert.ok(!reloaded.data.tasks.some(t => t.id === 99));
});
