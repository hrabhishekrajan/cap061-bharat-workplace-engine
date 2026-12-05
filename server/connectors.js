'use strict';
const { parseWhatsAppExport } = require('./ingest');

function todayKey() {
  return new Date().toISOString().slice(0, 10);
}

function ensureChatDocument(store, key, name, source) {
  let doc = store.data.documents.find(d => d.docKey === key);
  if (!doc) {
    doc = {
      id: `doc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      docKey: key,
      name,
      kind: 'chat',
      source,
      mime: 'text/plain',
      textContent: '',
      size: 0,
      createdAt: new Date().toISOString()
    };
    store.data.documents.unshift(doc);
  }
  return doc;
}

function appendMessages(store, doc, messages) {
  let added = 0;
  const existing = doc.textContent;
  for (const m of messages) {
    const line = `${m.datetime || ''} - ${m.sender}: ${String(m.text).replace(/\n/g, ' ')}`;
    if (!existing.includes(line)) {
      doc.textContent += (doc.textContent ? '\n' : '') + line;
      added++;
    }
    store.data.updates.unshift({
      author: m.sender || (doc.source === 'matrix' ? 'Matrix' : 'Chatwoot'),
      initials: String(m.sender || '??').split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase(),
      text: String(m.text).slice(0, 220),
      time: (m.datetime || new Date().toISOString()).slice(0, 20),
      channel: doc.source === 'matrix' ? 'Matrix' : 'Chatwoot'
    });
  }
  doc.size = doc.textContent.length;
  if (store.data.updates.length > 400) store.data.updates.length = 400;
  return added;
}

async function matrixSync(store, cfg) {
  if (!cfg.homeserver || !cfg.accessToken || !cfg.roomId) return { skipped: true };
  const since = store.data.connectorState.matrixSince;
  const url = `${cfg.homeserver.replace(/\/$/, '')}/_matrix/client/r0/sync?timeout=0${since ? `&since=${encodeURIComponent(since)}` : ''}`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${cfg.accessToken}` } });
  if (!res.ok) throw new Error(`Matrix sync failed: ${res.status}`);
  const body = await res.json();
  store.data.connectorState.matrixSince = body.next_batch;
  const room = body.rooms && body.rooms.join && body.rooms.join[cfg.roomId];
  if (!room || !room.timeline || !Array.isArray(room.timeline.events)) {
    store.save();
    return { added: 0 };
  }
  const doc = ensureChatDocument(store, `matrix-${cfg.roomId}-${todayKey()}`, `Matrix room ${cfg.roomId} · ${todayKey()}`, 'matrix');
  const messages = room.timeline.events
    .filter(e => e.type === 'm.room.message' && e.content && e.content.msgtype === 'm.text')
    .map(e => ({
      sender: (e.sender || 'matrix-user').split(':').shift().replace('@', ''),
      datetime: new Date(e.origin_server_ts || Date.now()).toISOString(),
      text: e.content.body
    }));
  const added = appendMessages(store, doc, messages);
  store.save();
  return { added };
}

async function chatwootPull(store, cfg) {
  if (!cfg.baseUrl || !cfg.apiToken || !cfg.accountId) return { skipped: true };
  const base = cfg.baseUrl.replace(/\/$/, '');
  const headers = { api_access_token: cfg.apiToken };
  const res = await fetch(`${base}/api/v1/accounts/${cfg.accountId}/conversations`, { headers });
  if (!res.ok) throw new Error(`Chatwoot pull failed: ${res.status}`);
  const body = await res.json();
  let added = 0;
  const payload = body.data && body.data.payload ? body.data.payload : (body.payload || []);
  for (const conv of payload.slice(0, 20)) {
    const msgRes = await fetch(`${base}/api/v1/accounts/${cfg.accountId}/conversations/${conv.id}/messages`, { headers });
    if (!msgRes.ok) continue;
    const msgs = await msgRes.json();
    const chatMessages = (msgs.payload || [])
      .filter(m => m.message_type === 0 || m.message_type === 'incoming' || m.message_type === 'outgoing')
      .filter(m => typeof m.content === 'string' && m.content.trim())
      .map(m => ({
        sender: m.sender && (m.sender.name || m.sender.available_name) || `chat-${conv.id}`,
        datetime: m.created_at ? new Date(m.created_at * 1000).toISOString() : new Date().toISOString(),
        text: m.content
      }));
    if (!chatMessages.length) continue;
    const doc = ensureChatDocument(store, `chatwoot-conv-${conv.id}`, `Chatwoot conversation #${conv.id}`, 'chatwoot');
    added += appendMessages(store, doc, chatMessages);
  }
  store.save();
  return { added };
}

function configFromEnv(env) {
  return {
    matrix: {
      homeserver: env.MATRIX_HOMESERVER || '',
      accessToken: env.MATRIX_ACCESS_TOKEN || '',
      roomId: env.MATRIX_ROOM_ID || ''
    },
    chatwoot: {
      baseUrl: env.CHATWOOT_BASE_URL || '',
      apiToken: env.CHATWOOT_API_TOKEN || '',
      accountId: env.CHATWOOT_ACCOUNT_ID || ''
    }
  };
}

function status(cfg) {
  return {
    matrix: {
      configured: Boolean(cfg.matrix.homeserver && cfg.matrix.accessToken && cfg.matrix.roomId),
      homeserver: cfg.matrix.homeserver || null
    },
    chatwoot: {
      configured: Boolean(cfg.chatwoot.baseUrl && cfg.chatwoot.apiToken && cfg.chatwoot.accountId),
      baseUrl: cfg.chatwoot.baseUrl || null
    }
  };
}

async function pullAll(store, cfg) {
  const results = {};
  for (const [name, fn] of [['matrix', matrixSync], ['chatwoot', chatwootPull]]) {
    try {
      results[name] = await fn(store, cfg[name]);
    } catch (e) {
      results[name] = { error: e.message };
    }
  }
  return results;
}

module.exports = { matrixSync, chatwootPull, configFromEnv, status, pullAll, ensureChatDocument, appendMessages };
