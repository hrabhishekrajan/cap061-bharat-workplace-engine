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

const SOURCE_LABELS = {
  matrix: 'Matrix',
  chatwoot: 'Chatwoot',
  mattermost: 'Mattermost',
  rss: 'RSS'
};

function appendMessages(store, doc, messages) {
  let added = 0;
  const existing = doc.textContent;
  const label = SOURCE_LABELS[doc.source] || String(doc.source || 'Connector').replace(/^\w/, c => c.toUpperCase());
  for (const m of messages) {
    const line = `${m.datetime || ''} - ${m.sender}: ${String(m.text).replace(/\n/g, ' ')}`;
    if (!existing.includes(line)) {
      doc.textContent += (doc.textContent ? '\n' : '') + line;
      added++;
    }
    store.data.updates.unshift({
      author: m.sender || label,
      initials: String(m.sender || '??').split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase(),
      text: String(m.text).slice(0, 220),
      time: (m.datetime || new Date().toISOString()).slice(0, 20),
      channel: label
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

async function mattermostPull(store, cfg) {
  if (!cfg.baseUrl || !cfg.token || !cfg.channelId) return { skipped: true };
  const base = cfg.baseUrl.replace(/\/$/, '');
  const headers = { Authorization: `Bearer ${cfg.token}` };
  const res = await fetch(`${base}/api/v4/channels/${encodeURIComponent(cfg.channelId)}/posts?per_page=50`, { headers });
  if (!res.ok) throw new Error(`Mattermost pull failed: ${res.status}`);
  const body = await res.json();
  const posts = body.posts || {};
  const order = body.order || [];
  store.data.connectorState.mattermostUsers = store.data.connectorState.mattermostUsers || {};
  const userNames = store.data.connectorState.mattermostUsers;
  const messages = [];
  for (const postId of order.slice().reverse()) {
    const post = posts[postId];
    if (!post || (post.type && post.type !== '')) continue;
    const text = typeof post.message === 'string' ? post.message.trim() : '';
    if (!text) continue;
    let sender = userNames[post.user_id];
    if (!sender) {
      try {
        const uRes = await fetch(`${base}/api/v4/users/${encodeURIComponent(post.user_id)}`, { headers });
        if (uRes.ok) {
          const u = await uRes.json();
          sender = u.first_name || u.nickname || u.username || `user-${post.user_id.slice(0, 6)}`;
        }
      } catch (e) { /* keep fallback */ }
      sender = sender || `user-${post.user_id.slice(0, 6)}`;
      userNames[post.user_id] = sender;
    }
    messages.push({
      sender,
      datetime: post.create_at ? new Date(post.create_at).toISOString() : new Date().toISOString(),
      text
    });
  }
  if (!messages.length) return { added: 0 };
  const doc = ensureChatDocument(store, `mattermost-${cfg.channelId}`, `Mattermost channel ${cfg.channelId}`, 'mattermost');
  const added = appendMessages(store, doc, messages);
  store.save();
  return { added };
}

async function silverbulletPull(store, cfg) {
  if (!cfg.baseUrl) return { skipped: true };
  const base = cfg.baseUrl.replace(/\/$/, '');
  const headers = cfg.token ? { Authorization: `Bearer ${cfg.token}` } : {};
  const res = await fetch(`${base}/index.json`, { headers });
  if (!res.ok) throw new Error(`SilverBullet pull failed: ${res.status}`);
  const pages = await res.json();
  let updated = 0;
  for (const page of pages.filter(p => String(p.name || '').endsWith('.md')).slice(0, 25)) {
    const pageRes = await fetch(`${base}/${encodeURIComponent(page.name)}`, { headers });
    if (!pageRes.ok) continue;
    const text = await pageRes.text();
    const key = `silverbullet-${page.name}`;
    let doc = store.data.documents.find(d => d.docKey === key);
    if (!doc) {
      doc = {
        id: `doc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
        docKey: key,
        name: `SilverBullet: ${page.name.replace(/\.md$/, '')}`,
        kind: 'document',
        source: 'silverbullet',
        mime: 'text/markdown',
        textContent: '',
        size: 0,
        createdAt: new Date().toISOString()
      };
      store.data.documents.unshift(doc);
    }
    if (doc.textContent !== text) {
      doc.textContent = text;
      doc.size = text.length;
      updated++;
    }
  }
  if (updated) store.save();
  return { updated };
}

function rssEntryField(item, tags) {
  for (const tag of tags) {
    const m = item.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i')) || item.match(new RegExp(`<${tag}[^>]*href="([^"]+)"`, 'i'));
    if (m) return m[1].trim();
  }
  return '';
}

function stripXml(text) {
  return String(text).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
}

function parseRssFeed(xml) {
  const entries = [];
  const blocks = [...String(xml).matchAll(/<(?:item|entry)[\s\S]*?<\/(?:item|entry)>/gi)];
  for (const b of blocks) {
    const item = b[0];
    const title = stripXml(rssEntryField(item, ['title']));
    const link = stripXml(rssEntryField(item, ['link', 'guid']));
    const date = stripXml(rssEntryField(item, ['pubDate', 'published', 'updated']));
    const summary = stripXml(rssEntryField(item, ['description', 'summary', 'content'])).slice(0, 600);
    if (title) entries.push({ title, link, date, summary });
  }
  return entries;
}

async function rssPull(store, cfg) {
  const feeds = (cfg.feeds || []).filter(Boolean);
  if (!feeds.length) return { skipped: true };
  let added = 0;
  for (const feedUrl of feeds.slice(0, 10)) {
    const res = await fetch(feedUrl, { signal: AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined });
    if (!res.ok) throw new Error(`RSS pull failed for ${feedUrl}: ${res.status}`);
    const xml = await res.text();
    const feedTitle = stripXml(rssEntryField(String(xml).split(/<item[\s>]|<entry[\s>]/i)[0], ['title'])) || feedUrl;
    const entries = parseRssFeed(xml);
    if (!entries.length) continue;
    const doc = ensureChatDocument(store, `rss-${feedTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`, `RSS: ${feedTitle}`, 'rss');
    const messages = entries.slice(0, 30).map(e => ({
      sender: feedTitle,
      datetime: e.date ? new Date(e.date).toISOString() : new Date().toISOString(),
      text: `${e.title}${e.summary ? ` \u2014 ${e.summary}` : ''}${e.link ? ` (${e.link})` : ''}`
    }));
    added += appendMessages(store, doc, messages);
  }
  if (added) store.save();
  return { added };
}

function parseFeedsEnv(value) {
  return String(value || '').split(',').map(s => s.trim()).filter(Boolean);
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
    },
    mattermost: {
      baseUrl: env.MATTERMOST_URL || '',
      token: env.MATTERMOST_TOKEN || '',
      channelId: env.MATTERMOST_CHANNEL_ID || ''
    },
    silverbullet: {
      baseUrl: env.SILVERBULLET_URL || '',
      token: env.SILVERBULLET_TOKEN || ''
    },
    rss: {
      feeds: parseFeedsEnv(env.BWE_RSS_FEEDS)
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
    },
    mattermost: {
      configured: Boolean(cfg.mattermost.baseUrl && cfg.mattermost.token && cfg.mattermost.channelId),
      baseUrl: cfg.mattermost.baseUrl || null
    },
    silverbullet: {
      configured: Boolean(cfg.silverbullet.baseUrl),
      baseUrl: cfg.silverbullet.baseUrl || null
    },
    rss: {
      configured: cfg.rss.feeds.length > 0,
      feeds: cfg.rss.feeds.length
    }
  };
}

async function pullAll(store, cfg) {
  const results = {};
  const sources = [
    ['matrix', matrixSync], ['chatwoot', chatwootPull],
    ['mattermost', mattermostPull], ['silverbullet', silverbulletPull], ['rss', rssPull]
  ];
  for (const [name, fn] of sources) {
    try {
      results[name] = await fn(store, cfg[name]);
    } catch (e) {
      results[name] = { error: e.message };
    }
  }
  return results;
}

module.exports = { matrixSync, chatwootPull, mattermostPull, silverbulletPull, rssPull, parseRssFeed, configFromEnv, status, pullAll, ensureChatDocument, appendMessages };
