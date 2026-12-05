# Bharat Workplace Engine — CAP-061

A bundled, self-hostable operations workspace: dashboard, real Node.js backend with authentication, source ingestion (PDF, Word, markdown notes from Obsidian/Joplin/Logseq/MarkText, CSV, WhatsApp chat exports), a chat-to-KPI drafting engine (local Ollama model or built-in heuristic extractor, always human-reviewed), Matrix + Chatwoot connectors, an MCP server, and an A2A/ACP-style agent endpoint.

> **Prototype status:** Production-grade features (TLS, rate limiting, audit-grade retention, RBAC granularity) are still on the roadmap — see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#security-posture-prototype). Do not enter real employee, incident, health or confidential business data until a threat model and privacy design have been reviewed.

## Quickstart

```bash
npm install
npm start            # → http://127.0.0.1:8787
npm test             # 11 node:test suites: engine, API flow, MCP handshake
```

Open the app, create the first account (it becomes the workspace admin), then use the **KPI Engine** module:

1. **Dump sources** — drag in files (`.md` from Obsidian/Joplin/Logseq/MarkText, `.pdf`, `.docx`, `.csv`, WhatsApp `.txt` chat exports) or paste a job description / KPI points / chat text.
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
| `BWE_CONNECTOR_INTERVAL_MS` | `60000` | Connector poll interval |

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

  Tools: `get_overview`, `list_tasks`, `create_task`, `update_task_status`, `ingest_document`, `generate_kpi_drafts`, `list_drafts`, `approve_draft`.
- **Agent endpoint (A2A/ACP-style)** — `GET /.well-known/agent.json` publishes an agent card; `POST /api/agent` accepts JSON-RPC `tasks/send` with skills: workspace overview, create task, draft KPIs from text, list drafts.
- **Exports** — approved KPIs CSV plus the in-app CSV exports for tasks, controls, shipments, safety actions and summary.

## Docker

```bash
docker build -t bharat-workplace-engine .
docker run -p 8080:8080 -v bwe-data:/data bharat-workplace-engine
```

## Included dashboard interactions

- Navigate Overview, Operations, Compliance, Logistics, Safety, Reports, KPI Engine, Desi Baithak and Workspace Settings.
- Search, filter and update work items; add tasks, controls, shipments, safety actions and demo guilds.
- Capture operational updates with local keyword suggestions (never AI-verified; review before treating as records).
- Sidebar counts, KPIs, compliance readiness and workspace-health signals derive from live data.
- Export CSVs; persist changes (server store in server mode, localStorage in demo mode); reset to the sample dataset.

## Important limitations and next steps

This prototype implements its own sessions and store instead of integrating an identity provider; Matrix/Chatwoot connectors are read-only polling (no federation, no appservice); KPI drafting is assistive — automated message-derived KPIs must never be the sole basis for individual performance decisions; there is no encryption at rest, audit-grade retention or validated DPDP/POSH compliance. A production deployment needs a reviewed threat model, secure identity (SSO/2FA), TLS, rate limiting, backup/retention controls and jurisdiction-specific legal review.

## Project

Sovereign Enterprise Mesh & Chat-to-KPI Engine · IIT Delhi CEP DTI Batch 10 · Capstone CAP-061.
