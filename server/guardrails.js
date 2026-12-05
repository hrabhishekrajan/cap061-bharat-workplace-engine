'use strict';

const PII_RULES = [
  { type: 'email', re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g },
  { type: 'phone', re: /(?:\+91[\s-]?)?\b[6-9]\d{9}\b/g },
  { type: 'aadhaar-like', re: /\b\d{4}\s?\d{4}\s?\d{4}\b/g }
];

const INJECTION_RULES = [
  { type: 'prompt-injection', re: /\b(?:ignore|disregard|forget)\s+(?:all\s+)?(?:the\s+)?(?:previous|prior|above|earlier)\s+(?:instructions|prompts?|rules?)\b/i },
  { type: 'prompt-injection', re: /\b(?:reveal|print|show)\s+(?:me\s+)?(?:your|the)\s+(?:system\s+)?(?:prompt|instructions)\b/i },
  { type: 'prompt-injection', re: /\byou\s+are\s+now\s+(?:a|an|in)\b/i }
];

const ABUSE_RULES = [
  { type: 'abuse', re: /\b(?:stupid|idiot|useless|shut up|pathetic)\b/i }
];

function maskMatches(text, re) {
  return String(text).replace(re, '[REDACTED]');
}

function scan(text) {
  const input = String(text || '');
  const findings = [];
  let masked = input;
  for (const rule of PII_RULES) {
    const matches = input.match(rule.re) || [];
    if (matches.length) {
      findings.push({ type: rule.type, count: matches.length, severity: 'pii' });
      masked = maskMatches(masked, rule.re);
    }
  }
  for (const rule of INJECTION_RULES) {
    const matches = input.match(rule.re) || [];
    if (matches.length) {
      findings.push({ type: rule.type, count: matches.length, severity: 'injection' });
      masked = maskMatches(masked, rule.re);
    }
  }
  for (const rule of ABUSE_RULES) {
    const matches = input.match(rule.re) || [];
    if (matches.length) {
      findings.push({ type: rule.type, count: matches.length, severity: 'abuse' });
      masked = maskMatches(masked, rule.re);
    }
  }
  const severity = findings.some(f => f.severity === 'injection')
    ? 'blocked'
    : findings.length >= 5 || findings.some(f => f.severity === 'abuse')
      ? 'flagged'
      : findings.length
        ? 'flagged'
        : 'clean';
  return { severity, findings, maskedText: severity === 'clean' ? input : masked };
}

function label(severity) {
  return { clean: null, flagged: 'Guardrails flagged content for review', blocked: 'Guardrails quarantined content with injection patterns' }[severity] || null;
}

module.exports = { scan, label, PII_RULES, INJECTION_RULES };
