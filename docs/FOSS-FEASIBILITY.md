# FOSS Feasibility Matrix

Turn-4 ecosystem review. Every item requested was researched (project docs, repos, community sources) and gated on one rule: **integrate only what runs inside this zero-dependency Node product without bloat**. Everything else is adopted as a pattern, reached through an open protocol, or explicitly deferred with a reason.

## Integrated in this release

| Item | What it is | License | Verdict | How it lands here |
|---|---|---|---|---|
| **Docling** (IBM, LF AI & Data) | PDF/DOCX/PPTX/HTML/image → Markdown conversion service | MIT | ✅ Feasible as optional external service (Python; not embeddable in Node) | `DOCLING_URL` — `/api/ingest` automatically falls back to Docling Serve (`POST /v1/convert/file`) for formats the built-in extractors can't read |
| **HY-Memory 2** (Tencent-Hunyuan) | Dual-process cognitive memory: layered facts, conflict reconciliation | Apache-2.0 | ✅ Pattern adopted (Python SDK not embeddable) | `server/memory.js` — layered memories (`fact`/`preference`/`decision`/`correction`), confirmation-on-duplicate, correction supersede, recency + relevance recall |
| **mem0 (memO)** | Memory layer for agents | Apache-2.0 | ✅ Pattern adopted | Same `server/memory.js` — remember/recall/forget API, MCP tools, UI panel |
| **Vellum Assistant** | Proactive heartbeat + typed memory | Fork (user's) | ✅ Pattern adopted (prior release) | Autonomy loop + memory kinds |
| **LiteLLM / New-API / llamafile / vLLM / Ollama** | OpenAI-compatible LLM gateways & runtimes | MIT / Apache-2.0 | ✅ Integrate via protocol, not dependency | `server/llm.js` — one OpenAI-compatible client (`LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL`) that auto-handles `/v1`; KPI drafting tries Ollama → any OpenAI-compatible endpoint → heuristics |
| **LlamaGuard / NeMo Guardrails** | LLM safety scanners | Meta license / Apache-2.0 | ✅ Heuristic core now; LLM-guard optional later | `server/guardrails.js` — PII detection + masking, prompt-injection and abuse patterns, severity levels (`clean`/`flagged`/`blocked`), scan on every ingest |
| **Mattermost** | Self-hosted team chat | MIT/Apache (core MIT-era) | ✅ Feasible connector | `MATTERMOST_URL` + `MATTERMOST_TOKEN` + `MATTERMOST_CHANNEL_ID` — REST v4 posts polling, username resolution, same append/dedupe pipeline as Matrix/Chatwoot |
| **SilverBullet** | Markdown PKM web app | MIT (fork of user interest) | ✅ Feasible connector | `SILVERBULLET_URL` + optional `SILVERBULLET_TOKEN` — pulls `index.json`, syncs raw page markdown as documents |
| **RSS/Atom feeds** (news, blogs, Substack, Medium, press) | Open syndication | — | ✅ Feasible connector (every named source publishes feeds; no scraper needed) | `BWE_RSS_FEEDS` (comma-separated URLs) — RSS 2.0 + Atom parsing, items appended to a per-feed document |
| **S3 / presigned URLs** | Object storage | — | ✅ Feasible via URL ingestion | `POST /api/ingest/url` fetches any public/presigned http(s) URL (SSRF-guarded: private ranges refused) and ingests it |
| **URL sources** (Reddit `.json`, wikis, docs pages) | Public web content | — | ✅ Same endpoint | HTML→text, JSON→pretty JSON, plain text; JSON also enables Reddit-style API pages |
| **Social/enterprise SSO** (Google, Microsoft, LinkedIn, Keycloak, Authentik…) | OIDC providers | — | ✅ One generic OIDC implementation covers all compliant providers | `OAUTH_*` env vars — authorization-code flow with state, discovery via `OAUTH_ISSUER`, account link/create by verified email, one-click button on the login gate |
| **PocketBase** | Batteries-included backend | MIT | ✅ Pattern adopted ("PocketBase-simple" deploy) | Single binary-ish Node app, one JSON store, `docker run` with one volume; no DB, no external services required |
| **MCP** (Model Context Protocol) | Tool protocol | MIT | ✅ Already integrated; extended | 2 new tools: `remember`, `recall` (now 10 tools) |
| **n8n** | Workflow automation | Fair-code | ✅ Already integrated (prior release) | `BWE_WEBHOOK_URL` events |

## Adopted as patterns only (no dependency, no runtime coupling)

| Item | Verdict | Reasoning |
|---|---|---|
| **PicoClaw** (sipeed) | Pattern only | Go CLI assistant for $10 boards; its value is *extreme* lightness (memory files, skills, <10MB RAM) — that philosophy is already this repo's design rule (zero framework, one JSON file, lazy deps). Bundling a Go binary would violate "lightest". |
| **ZClaw** (hashangit) | Pattern only | Headless command-driven agent CLI; same conclusion as PicoClaw. Our ACP/MCP/agent surfaces expose equivalent capability. |
| **OpenCLI** (jackwener et al.) | Pattern only | Browser-automation CLI using your logged-in Chrome session; needs a desktop Chrome bridge — out of scope for a server product. Its "any website → CLI" idea maps to our URL-ingest endpoint for read-only sources. |
| **cli-anything-web** | Not found as a distinct maintained FOSS project in research; treated as covered by OpenCLI above. |
| **Paper2Agent** (jmiao24) | Pattern only | Transforms research papers into MCP tool servers. We already expose MCP + ACP + A2A; the pattern (any source → callable tools) is fulfilled by ingest → KPI drafts → MCP tools. Adding a Python multi-agent pipeline would not fit a Node zero-dep bundle. |
| **smolagents / PocketFlow / LangGraph** | Pattern only | Agent orchestration frameworks (Python/TS). Our needs — intent routing, tool calls, approval gating, autonomy loop — are implemented natively in ~100 lines each; a framework would add deps against the "lightest" goal. |
| **Emdash / CMS / Cloudflare Pages** | Deferred | Orchestration UI / CMS / hosting platform rather than an engine component. The single-file `index.html` is already deployable to Cloudflare Pages as a static demo; server mode is self-hosted by design (sovereign deployment). |
| **Obsidian / Joplin / Logseq / MarkText** | Covered generically | All are local-markdown apps; SilverBullet-style connector pattern extends to any markdown folder over WebDAV/file sync. Their exports (.md) ingest natively today. |

## Explicitly deferred

| Item | Reason |
|---|---|
| **Facebook / Twitter-X / Reddit native OAuth logins** | None of these issue plain-OIDC tokens for self-hosted apps without approved developer apps, per-user review and auditing (Facebook requires App Review; X API tiers are paid; Reddit's OAuth is provider-specific, not OIDC). One generic OIDC implementation (shipped) plus per-provider adapters would add maintenance and ToS risk for zero offline value. Documented extension point: `server/auth.js` → `getOrCreateOAuthUser`. |
| **WhatsApp / Chatwoot *write-back*** | Read-only connectors are deliberate: the engine never auto-publishes anything (approval-gated autonomy). |

## Net effect on weight

- **Dependencies added: 0.** All new integrations are `node:http`-native (`fetch`, stdlib) and env-gated — the server still runs with `node server/index.js` and zero npm packages.
- **New modules:** `server/llm.js`, `server/memory.js`, `server/guardrails.js`; extensions to `connectors.js`, `ingest.js`, `auth.js`, `index.js`, `agent.js`, `mcp-server.js`.
- **New endpoints:** `/api/memory`, `/api/ingest/url`, `/api/auth/oauth/{config,login,callback}`.
- **New tests:** `tests/memory-guardrails.test.js` (memory lifecycle, guardrail severity/masking, RSS/Atom parsing, mock OpenAI-compatible LLM drafting, OAuth flow against a mock IdP, SSRF refusal).
