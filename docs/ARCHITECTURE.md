# Architecture

## Layout

```
index.html                Frontend (single-file app: dashboard + KPI Engine module + auth gate)
server/
  index.js                HTTP server: static files, REST API, sessions, connector loop
  store.js                JSON-file persistence (atomic writes, seeded demo data)
  auth.js                 scrypt password hashing, cookie sessions, origin checks
  ingest.js               Text extraction (.md/.txt/.csv/.pdf/.docx) + WhatsApp parsing + kind detection
  kpi-engine.js           KPI drafting: heuristic extractor + Ollama + OpenAI-compatible LLM, workspace summary
  llm.js                  OpenAI-compatible chat-completions client (LiteLLM / llamafile / New-API / vLLM)
  memory.js               Layered working memory: remember/recall/forget, confirmation, correction supersede
  guardrails.js           PII masking, prompt-injection and abuse scanning with severity levels
  connectors.js           Matrix /sync + Chatwoot + Mattermost + SilverBullet + RSS/Atom pulls
  ingest.js               Text extraction + WhatsApp parsing + kind detection + Docling + URL fetching
  agent.js                A2A/ACP-style agent card + JSON-RPC agent endpoint (memory-aware)
  mcp-server.js           MCP stdio server (JSON-RPC 2.0) exposing engine tools
  autonomy.js             Approval-gated autonomy loop + n8n-compatible webhooks
  acp-agent.js            Agent Client Protocol v1 stdio agent
tests/                    node:test suites: engine, API flow, MCP handshake, memory/guardrails/LLM/OAuth
```

## Data flow

```
 Obsidian/Joplin/Logseq/MarkText (.md) ─┐
 Word (.docx) / PDF (.pdf) / CSV ───────┤→ POST /api/ingest ─→ documents[] ─→ generate drafts
 WhatsApp chat export (.txt) ───────────┘         │                    (heuristic or Ollama)
 Matrix room  ── /sync poll ──┐                    ↓
 Mattermost  ── REST v4 poll ─┤        drafts[] ── human review ── approve ──→ kpis[] ──→ dashboard/CSV
 Chatwoot inbox ── REST ──────┤           ↑ rejected drafts are remembered as corrections
 SilverBullet space ── HTTP ────┤      memories[] (facts, preferences, decisions, corrections)
 RSS/Atom feeds ── poll ────────┘
 Any URL (docs, Reddit JSON, presigned S3) ─→ POST /api/ingest/url
```

Every ingested source passes through `guardrails.scan` before storage: PII is masked,
prompt-injection content is quarantined (severity `blocked`) and abuse/PII-heavy content
is flagged — findings are stored on the document and mirrored to the compliance feed.

Nothing is auto-published: drafts carry `status: draft` until a human approves or rejects
them, and each draft records which engine produced it (`heuristic-v1`, `ollama:<model>` or `llm:<model>`).

## Surfaces

| Surface | Where | Notes |
| --- | --- | --- |
| Web app | `GET /` | Same dashboard; adds login gate + KPI Engine module when served by the backend |
| REST API | `/api/*` | Cookie-session auth (`scrypt` hashes, `SameSite=Strict`), same-origin enforcement on mutations |
| MCP server | `node server/mcp-server.js` | stdio JSON-RPC 2.0, protocol `2024-11-05`; tools: `get_overview`, `list_tasks`, `create_task`, `update_task_status`, `ingest_document`, `generate_kpi_drafts`, `list_drafts`, `approve_draft`, `remember`, `recall` |
| Agent (A2A/ACP-style) | `GET /.well-known/agent.json`, `POST /api/agent` | JSON-RPC `tasks/send` with skills: overview, create task, draft KPIs, list drafts |
| Export | `GET /api/export/kpis.csv` | Approved KPIs CSV |
| ACP agent | `node server/acp-agent.js` | Agent Client Protocol v1 (Zed): `initialize`, `session/new`, `session/prompt`, streamed `session/update` chunks |
| Autonomy | loop in `server/autonomy.js`; `GET /api/autonomy`, `POST /api/autonomy/run` | Periodic cycle: connector pulls, auto-drafting of undrafted sources, attention briefs (overdue tasks, pending reviews, delayed shipments). Approval-gated: autonomous output is drafts, feed entries and webhook events only. |
| Working memory | `/api/memory` (GET/POST/DELETE) | Layered memory (`fact`/`preference`/`decision`/`correction`) with duplicate confirmation and correction supersede; keyword+recency recall; captured from agent `remember: …` instructions and draft rejections; injected into agent drafting context |
| Guardrails | applied in `/api/ingest` and `/api/ingest/url` | PII masking, prompt-injection quarantine, abuse flagging; findings persisted per document |
| URL ingestion | `POST /api/ingest/url` | http(s) fetch with SSRF protection (private ranges refused), HTML→text, JSON→pretty JSON; covers wikis, Reddit `.json`, presigned S3 |
| OAuth SSO | `GET /api/auth/oauth/{config,login,callback}` | Generic OIDC authorization-code flow with state; discovery via `OAUTH_ISSUER`; accounts linked/created by verified email |
| LLM gateway | `server/llm.js` via `LLM_BASE_URL`/`LLM_API_KEY`/`LLM_MODEL` | OpenAI-compatible `/v1/chat/completions` client; drafting order: Ollama → OpenAI-compatible → heuristics |
| Docling conversion | optional via `DOCLING_URL` | `/api/ingest` falls back to Docling Serve for formats built-in extractors can't parse |

## Storage

Single JSON file `<dataDir>/bwe-store.json` (default `<repo>/data/`, override with
`BWE_DATA_DIR`), written atomically via temp-file rename. Users, sessions, documents,
drafts, KPIs and all workspace collections live there. Swap `server/store.js` for a
database without touching the rest of the stack.

## Engine strategy

1. If `OLLAMA_URL` is set, drafts are generated by the local model (`/api/generate`,
   JSON-constrained output, 60s timeout) — fully local, no data leaves the machine.
2. Else if `LLM_BASE_URL` + `LLM_MODEL` are set, drafts are generated through any
   OpenAI-compatible gateway (LiteLLM proxy, llamafile, New-API, vLLM…).
3. On any LLM failure (or when unset), a deterministic heuristic extractor runs:
   bullet/KPI-point parsing, JD responsibility extraction, chat metric mining
   (participation, quantified mentions, positive/negative signal share).
3. The failure reason is stored in `meta.lastEngineError` for transparency.

## Connectors

All are optional and read-only (no writes leave the workspace):

- **Matrix**: polls `/_matrix/client/r0/sync` with a user access token; new `m.room.message`
  events are appended to a per-room-per-day chat document and mirrored to the activity feed.
- **Chatwoot**: pulls conversations + messages via the application API; incoming/outgoing
  messages become chat documents and feed entries.
- **Mattermost**: REST v4 `channels/{id}/posts` polling with a bearer token; usernames are
  resolved once and cached in `connectorState`.
- **SilverBullet**: fetches `/index.json` and syncs raw markdown pages as documents.
- **RSS/Atom**: parses RSS 2.0 + Atom feeds (news, blogs, Substack, press) into a per-feed
  document with deduplicated entries.

## Security posture (prototype)

- Passwords: scrypt with per-user salt; sessions: random 256-bit tokens, HttpOnly +
  SameSite=Strict cookies, 7-day expiry, persisted server-side.
- Mutating API requests require an authenticated session and a same-origin header.
- Static serving is path-traversal guarded; bodies capped at 30 MB.
- Rate limiting (`server/hardening.js`): per-IP fixed-window buckets — 300/min for
  general API, 10/min for login/register/OAuth callback (tuned via
  `BWE_RATE_MAX`, `BWE_RATE_MAX_AUTH`, `BWE_RATE_WINDOW_MS`), 429 + `Retry-After`.
- Audit log: append-only `store.data.audit` (capped 1000) records logins and
  failures, registrations, ingests, draft approve/reject, memory edits, resets.
- Backups: `runBackup` copies the store to `<data dir>/backups/` every
  `BWE_BACKUP_INTERVAL_MS` (default 6 h), keeping `BWE_BACKUP_KEEP` (default 10).
- Still missing for production: TLS termination (put behind a reverse proxy),
  RBAC granularity, and data-retention controls.
