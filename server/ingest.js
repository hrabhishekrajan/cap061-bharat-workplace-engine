'use strict';
const path = require('path');

const KINDS = ['chat', 'jd', 'kpi-points', 'document'];

const WHATSAPP_LINE = /^(\d{1,2}[\/.\-]\d{1,2}[\/.\-]\d{2,4}),?\s+(\d{1,2}:\d{2}(?::\d{2})?\s*(?:[APap][Mm])?)\s*[-–]\s*([^:]{1,80}):\s?([\s\S]*?)$/;

function looksLikeWhatsApp(text) {
  const lines = String(text).split(/\r?\n/);
  let hits = 0;
  for (const line of lines.slice(0, 400)) if (WHATSAPP_LINE.test(line)) hits++;
  return hits >= 3;
}

function detectKind(filename, text) {
  const lower = String(filename || '').toLowerCase() + '\n' + String(text || '').slice(0, 4000).toLowerCase();
  if (looksLikeWhatsApp(text)) return 'chat';
  if (/job\s*description|responsibilities|requirements\s*[:\-]|role\s*overview|key\s*responsibilities/.test(lower)) return 'jd';
  if (/kpi|key\s*performance|okr|target\s*[:\-]|metric/.test(lower) && /[\n\r]|\d/.test(String(text))) return 'kpi-points';
  return 'document';
}

function normalizeKind(kind) {
  return KINDS.includes(kind) ? kind : null;
}

function parseWhatsAppExport(text) {
  const messages = [];
  let current = null;
  for (const line of String(text).split(/\r?\n/)) {
    const m = line.match(WHATSAPP_LINE);
    if (m) {
      if (current) messages.push(current);
      current = { datetime: `${m[1]} ${m[2]}`, sender: m[3].trim(), text: m[4].trim() };
    } else if (current && line.trim()) {
      current.text += '\n' + line.trim();
    }
  }
  if (current) messages.push(current);
  return messages;
}

function parseBulletPoints(text) {
  const points = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    const m = line.match(/^(?:[-*•·]|\d+[.)])\s+(.{3,300})$/);
    if (m) points.push(m[1].trim());
  }
  return points;
}

function parseHeadings(text) {
  const heads = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const m = raw.match(/^#{1,4}\s+(.{2,120})$/);
    if (m) heads.push(m[1].trim());
  }
  return heads;
}

function stripMarkdown(text) {
  return String(text)
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/[*_`>#]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

async function extractText({ filename, mime, base64, text }) {
  if (typeof text === 'string' && text.length) {
    return { text, bytes: Buffer.byteLength(text) };
  }
  if (!base64) throw new Error('Provide either text or base64 content');
  const buf = Buffer.from(base64, 'base64');
  const ext = path.extname(String(filename || '')).toLowerCase();
  if (ext === '.pdf' || mime === 'application/pdf') {
    let pdfParse;
    try {
      pdfParse = require('pdf-parse');
    } catch (e) {
      throw new Error('PDF support needs the bundled dependency. Run: npm install');
    }
    const result = await pdfParse(buf);
    return { text: result.text || '', bytes: buf.length };
  }
  if (ext === '.docx' || /wordprocessingml/.test(String(mime))) {
    let mammoth;
    try {
      mammoth = require('mammoth');
    } catch (e) {
      throw new Error('Word (.docx) support needs the bundled dependency. Run: npm install');
    }
    const result = await mammoth.extractRawText({ buffer: buf });
    return { text: result.value || '', bytes: buf.length };
  }
  if (/^\.(png|jpe?g|webp|bmp)$/.test(ext) || /^image\//.test(String(mime || ''))) {
    let tesseract;
    try {
      tesseract = require('tesseract.js');
    } catch (e) {
      throw new Error('Image OCR needs the bundled dependency. Run: npm install');
    }
    const { data } = await tesseract.recognize(buf, 'eng');
    return { text: data.text || '', bytes: buf.length, ocr: true };
  }
  if (/^\.(md|markdown|txt|log|csv|json|html?)$/.test(ext) || !ext) {
    return { text: buf.toString('utf8'), bytes: buf.length };
  }
  throw new Error(`Unsupported file type "${ext || 'unknown'}". Supported: .md .txt .csv .log .pdf .docx (and any text file)`);
}

module.exports = { KINDS, detectKind, normalizeKind, parseWhatsAppExport, parseBulletPoints, parseHeadings, stripMarkdown, extractText, looksLikeWhatsApp };
