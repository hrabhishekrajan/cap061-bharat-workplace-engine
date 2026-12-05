'use strict';

function chatUrl(baseUrl) {
  const base = String(baseUrl).replace(/\/$/, '');
  return /\/v\d+$/.test(base) ? base + '/chat/completions' : base + '/v1/chat/completions';
}

function extractJson(text) {
  const raw = String(text).trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  try {
    return JSON.parse(raw);
  } catch (e) {
    const start = raw.indexOf('[');
    const end = raw.lastIndexOf(']');
    if (start >= 0 && end > start) {
      try { return JSON.parse(raw.slice(start, end + 1)); } catch (e2) { return null; }
    }
    return null;
  }
}

async function chatComplete(cfg, messages, { timeoutMs = 60000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
    const res = await fetch(chatUrl(cfg.baseUrl), {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify({ model: cfg.model, messages, stream: false })
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`LLM responded ${res.status}${detail ? ': ' + detail.slice(0, 160) : ''}`);
    }
    const body = await res.json();
    const content = body.choices && body.choices[0] && body.choices[0].message && body.choices[0].message.content;
    if (typeof content !== 'string' || !content.trim()) throw new Error('LLM returned empty content');
    return content;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { chatUrl, chatComplete, extractJson };
