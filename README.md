# Bharat Workplace Engine — CAP-061

A bundled, self-hostable, autonomously operating operations workspace: dashboard, real Node.js backend with authentication, source ingestion (PDF, Word, images via OCR, markdown notes from Obsidian/Joplin/Logseq/MarkText, CSV, WhatsApp chat exports), a chat-to-KPI drafting engine (local Ollama, any OpenAI-compatible LLM, or built-in heuristic extractor, always human-reviewed), Matrix + Chatwoot + Mattermost + SilverBullet + RSS connectors, layered working memory with guardrails, optional Docling document conversion, generic OIDC single sign-on and an approval-gated autonomy loop with n8n-compatible webhooks, an MCP server, and agents over both the Agent Client Protocol (ACP, used by editors like Zed) and an A2A-style JSON-RPC endpoint. Built on FOSS — see [docs/OPEN-SOURCE-NOTICES.md](docs/OPEN-SOURCE-NOTICES.md) and the feasibility-gated integration matrix in [docs/FOSS-FEASIBILITY.md](docs/FOSS-FEASIBILITY.md).

> **Prototype status:** Production-grade features (TLS, rate limiting, audit-grade retention, RBAC granularity) are still on the roadmap — see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#security-posture-prototype). Do not enter real employee, incident, health or confidential business data until a threat model and privacy design have been reviewed.

## Quickstart

```bash
npm install
npm start            # → http://127.0.0.1:8787
npm test             # 11 node:test suites: engine, API flow, MCP handshake
```

Open the app, create the first account (it becomes the workspace admin), then use the **KPI Engine** module:

1. **Dump sources** — drag in files (`.md` from Obsidian/Joplin/Logseq/MarkText, `.pdf`, `.docx`, `.csv`, WhatsApp `.txt` chat exports, images via OCR) or paste a job description / KPI points / chat text.
2. **Draft KPIs** — the engine proposes KPIs per source. With `OLLAMA_URL` set it uses your local model; otherwise a deterministic heuristic extractor runs. Every draft records which engine produced it.
3. **Review** — approve drafts to publish tracked KPIs (CSV export included) or reject them. Nothing is auto-published.

The dashboard still works standalone: opening `index.html` directly runs the original browser-only demo mode (localStorage, no server).

## Configuration (environment)

| Variable | Default | Purpose |
| --- | --- | --- |
| `BWE_PORT` / `BWE_HOST` | `8787` / `127.0.0.1` | HTTP bind |
| `BWE_DATA_DIR` | `<repo>/data` | JSON store location |
| `BWE_ALLOW_REGISTRATION` | `true` | Set `false` to disable sign-up |
| `OLLAMA_URL` / `OLLAMA_MODEL` | unset / `llama3.2` | Local LLM drafting (e.g. `http://127.0.0.1:11434`); heuristic fallback otherwise |
| `MATRIX_HOMESERVER` / `MATRIX_ACCESS_TOKEN` / `MATRIX_ROOM_ID` | unset | Matrix `/sync` polling → chat documents + activity feed |
| `CHATWOOT_BASE_URL` / `CHATWOOT_API_TOKEN` / `CHATWOOT_ACCOUNT_ID` | unset | Chatwoot conversation pull |
| `LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL` | unset | Any OpenAI-compatible endpoint (LiteLLM proxy, llamafile, New-API, vLLM…). Used for KPI drafting when Ollama is not configured |
| `DOCLING_URL` | unset | Docling Serve base URL; used to convert formats the built-in extractors can't read (PPTX, XLSX, scanned layouts) |
| `MATTERMOST_URL` / `MATTERMOST_TOKEN` / `MATTERMOST_CHANNEL_ID` | unset | Mattermost REST v4 posts polling (bot/personal access token) |
| `SILVERBULLET_URL` / `SILVERBULLET_TOKEN` | unset | SilverBullet markdown space sync (`/index.json` + raw pages) |
| `BWE_RSS_FEEDS` | unset | Comma-separated RSS/Atom feed URLs (news, blogs, Substack, press) pulled into documents |
| `OAUTH_ISSUER` / `OAUTH_CLIENT_ID` / `OAUTH_CLIENT_SECRET` | unset | Generic OIDC single sign-on (discovery via issuer; or set `OAUTH_AUTH_URL` / `OAUTH_TOKEN_URL` / `OAUTH_USERINFO_URL` explicitly). Works with Google, Microsoft, LinkedIn, Keycloak, Authentik… |
| `OAUTH_SCOPES` / `OAUTH_LABEL` | `openid email profile` / `OIDC` | SSO scopes and login-button label |
| `BWE_CONNECTOR_INTERVAL_MS` | `60000` | Connector poll interval |
| `BWE_AUTONOMY` | `on` | Autonomous loop (connector pulls, auto-drafting, attention scans) — publishing stays human-approved |
| `BWE_AUTONOMY_INTERVAL_MS` | `900000` | Autonomy cycle interval (default 15 min) |
| `BWE_WEBHOOK_URL` | unset | n8n-compatible event webhook: `drafts.auto_generated`, `attention.scan` |
| `BWE_RATE_MAX` / `BWE_RATE_MAX_AUTH` | `300` / `10` | Rate limits per IP per minute (API / auth+register+OAuth callback) |
| `BWE_RATE_WINDOW_MS` | `60000` | Rate-limit window |
| `BWE_BACKUP_INTERVAL_MS` | `21600000` | Automatic store backup interval (6 h); `0` disables |
| `BWE_BACKUP_KEEP` | `10` | Rotating backups kept in `<data dir>/backups/` |

Example with everything enabled:

```bash
OLLAMA_URL=http://127.0.0.1:11434 OLLAMA_MODEL=llama3.2 \
MATRIX_HOMESERVER=https://matrix.example.org MATRIX_ACCESS_TOKEN=… MATRIX_ROOM_ID='!room:example.org' \
CHATWOOT_BASE_URL=https://app.chatwoot.com CHATWOOT_API_TOKEN=… CHATWOOT_ACCOUNT_ID=1 \
npm start
```

## Bundled interfaces

- **Web app** — the dashboard plus login gate and KPI Engine module, served at `/`.
- **REST API** — auth, workspace state sync, ingestion, drafts, KPIs, exports (`/api/*`).
- **MCP server** — `node server/mcp-server.js` (stdio, JSON-RPC 2.0, protocol `2024-11-05`). Register it in any MCP client:

  ```json
  { "mcpServers": { "bharat-workplace": { "command": "node", "args": ["/path/to/server/mcp-server.js"] } } }
  ```

  Tools: `get_overview`, `list_tasks`, `create_task`, `update_task_status`, `ingest_document`, `generate_kpi_drafts`, `list_drafts`, `approve_draft`, `remember`, `recall`.
- **Agent Client Protocol (ACP) agent** — `node server/acp-agent.js` speaks ACP v1 over stdio (`initialize`, `session/new`, `session/prompt` with streamed updates), so ACP clients such as Zed can drive the engine from an editor.
- **Agent endpoint (A2A-style)** — `GET /.well-known/agent.json` publishes an agent card; `POST /api/agent` accepts JSON-RPC `tasks/send` with skills: workspace overview, create task, draft KPIs from text, list drafts.
- **Autonomous operation** — a background loop (`BWE_AUTONOMY`, on by default) runs connector pulls, auto-generates KPI drafts for new sources, and posts attention briefs (overdue tasks, drafts awaiting review, delayed shipments). Nod-style consent: autonomous output is limited to drafts, feed entries and webhook events — KPI publishing always requires human approval. `GET /api/autonomy` shows loop state; `POST /api/autonomy/run` triggers a cycle.
- **Working memory** — durable facts, preferences, decisions and corrections with duplicate confirmation and correction supersede (`/api/memory`). The agent recalls relevant memories when drafting KPIs and captures `remember: …` instructions; rejected drafts are remembered as corrections. Exposed in the KPI Engine view, the agent, and MCP (`remember`/`recall`).
- **Guardrails** — every ingested source is scanned for PII (masked with `[REDACTED]`), prompt-injection patterns (quarantined) and abuse (flagged); findings are stored on the document and surfaced in the compliance feed.
- **URL ingestion** — `POST /api/ingest/url` pulls any http(s) page, JSON API (e.g. Reddit `.json`) or presigned S3 object into the engine; private/internal addresses are refused.
- **Single sign-on** — generic OIDC authorization-code flow with state validation (`/api/auth/oauth/login` → callback); accounts are linked by verified email and the login gate shows a one-click button when configured.
- **Exports** — approved KPIs CSV plus the in-app CSV exports for tasks, controls, shipments, safety actions and summary.
- **Hardening** — per-IP rate limiting (tighter on auth/register), same-origin CSRF guard, append-only audit log (`store.data.audit`, capped at 1000 events: logins, ingests, draft decisions, memory edits, resets) and automatic rotating backups of the store to `<data dir>/backups/`.

## Deploy

Full per-OS guide (Linux systemd, Docker/compose, Windows Task Scheduler and
macOS launchd, TLS reverse proxy, backup/upgrade) lives in
[deploy/README.md](deploy/README.md). Quickstarts:

```bash
# Linux (systemd service)
sudo bash deploy/linux/install.sh

# Docker / compose
docker compose -f deploy/docker-compose.yml up -d --build
```

```bat
:: Windows — double-click, serves http://127.0.0.1:8787
deploy\windows\start-bwe.bat
```

## Included dashboard interactions

- Navigate Overview, Operations, Compliance, Logistics, Safety, Reports, KPI Engine, Desi Baithak and Workspace Settings.
- Search, filter and update work items; add tasks, controls, shipments, safety actions and demo guilds.
- Capture operational updates with local keyword suggestions (never AI-verified; review before treating as records).
- Sidebar counts, KPIs, compliance readiness and workspace-health signals derive from live data.
- Export CSVs; persist changes (server store in server mode, localStorage in demo mode); reset to the sample dataset.

## Important limitations and next steps

This prototype implements its own sessions and store instead of integrating an identity provider; Matrix/Chatwoot connectors are read-only polling (no federation, no appservice); KPI drafting is assistive — automated message-derived KPIs must never be the sole basis for individual performance decisions; there is no encryption at rest, audit-grade retention or validated DPDP/POSH compliance. Rate limiting, audit logging, CSRF (same-origin) and automated backups are built in; a production deployment still needs a reviewed threat model, secure identity (SSO/2FA), TLS termination and jurisdiction-specific legal review.

## Project

Sovereign Enterprise Mesh & Chat-to-KPI Engine · IIT Delhi CEP DTI Batch 10 · Capstone CAP-061.
