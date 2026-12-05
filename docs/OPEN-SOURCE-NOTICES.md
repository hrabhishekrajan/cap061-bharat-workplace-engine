# Open-source integration notices

The Bharat Workplace Engine is built on and inspired by FOSS projects. Code dependencies
are listed with their licenses; protocol implementations and architecture patterns are
adopted from the projects noted below. All fork-based work in this repository respects
upstream licenses (Apache-2.0 and MIT permit this use with attribution).

## Code dependencies (npm)

| Dependency | License | Role in the engine |
| --- | --- | --- |
| [tesseract.js](https://github.com/naptha/tesseract.js) | Apache-2.0 | OCR for image ingestion (PNG/JPEG/WebP/BMP → text → KPI drafting) |
| [pdf-parse](https://github.com/nisaacsons/pdf-parse) (wraps Mozilla pdf.js) | MIT / Apache-2.0 | PDF text extraction |
| [mammoth](https://github.com/mwilliamson/mammoth.js) | BSD-2-Clause | Word (.docx) text extraction |

## Protocol implementations (spec adopted, code written fresh)

| Project / spec | License | Adopted as |
| --- | --- | --- |
| [Agent Client Protocol](https://github.com/zed-industries/agent-client-protocol) (Zed Industries; fork `agent-client-protocol` in this org) | Apache-2.0 | `server/acp-agent.js` — ACP v1 stdio agent: `initialize`, `session/new`, `session/prompt`, streamed `session/update` chunks, `end_turn` stop reason. Editors speaking ACP (e.g. Zed) can drive the engine. |
| [Model Context Protocol](https://modelcontextprotocol.io) | MIT (spec) | `server/mcp-server.js` — MCP stdio server, protocol `2024-11-05`, 8 workspace tools. |
| [Matrix Client-Server API](https://spec.matrix.org) | Apache-2.0 (spec) | `server/connectors.js` — read-only `/sync` polling. |
| [Chatwoot API](https://developers.chatwoot.com) | MIT (product) | `server/connectors.js` — conversation/message pull. |
| [Mattermost REST API v4](https://docs.mattermost.com/api) | MIT (product) | `server/connectors.js` — read-only channel posts polling with bearer token. |
| [SilverBullet HTTP API](https://docs.silverbullet.md) | MIT (product) | `server/connectors.js` — markdown space sync (`/index.json` + raw pages, optional bearer token). |
| RSS 2.0 / Atom (IETF RFC 4287, RSS Advisory Board spec) | open specs | `server/connectors.js` — feed parsing for news/blogs/Substack/press ingestion. |
| [OpenID Connect Core 1.0](https://openid.net/specs/openid-connect-core-1_0.html) | OpenID Foundation spec (free to implement) | `server/auth.js` — generic authorization-code SSO with discovery (`/.well-known/openid-configuration`), state validation, email-based account linking. |
| [OpenAI Chat Completions API](https://platform.openai.com/docs/api-reference/chat) | de-facto open standard | `server/llm.js` — client for any compatible endpoint: [LiteLLM](https://github.com/BerriAI/litellm) (MIT), [llamafile](https://github.com/Mozilla-Ocho/llamafile) (Apache-2.0), [New-API](https://github.com/QuantumNous/new-api), [vLLM](https://github.com/vllm-project/vllm) (Apache-2.0). |
| [Docling Serve API](https://github.com/docling-project/docling-serve) | MIT (product) | optional `DOCLING_URL` fallback in `server/ingest.js` for formats the built-in extractors can't parse. |

## Architecture patterns adopted from FOSS agents

| Project | License | Pattern adopted |
| --- | --- | --- |
| [Nod](https://github.com/n8n-io/nod) by n8n (fork `nod` in this org) | Apache-2.0 | *Autonomy with consent*: the engine acts on its own (connector pulls, auto-drafting, attention briefs) but **asks before it acts** on anything outbound — KPI publishing is always human-approved, and autonomous activity is limited to drafts, feed entries and webhook notifications. |
| [Vellum Assistant](https://github.com/vellum-ai/vellum-assistant) (fork `vellum-assistant` in this org) | MIT | *Proactive heartbeat*: a recurring cycle re-reads the workspace, looks for unfinished/due-soon work and surfaces an attention brief instead of waiting for the user. |
| [Goose](https://github.com/block/goose) (fork `goose` in this org) | Apache-2.0 | *Declarative skill registry*: the agent card and MCP tools expose discrete, documented skills rather than a monolithic chat endpoint. |
| [PocketPal AI](https://github.com/a-ghorbani/pocketpal-ai) (fork in this org) | MIT | *Local-first inference*: Ollama is the primary drafting engine; nothing leaves the machine, with the heuristic extractor as offline fallback. |
| [mem0](https://github.com/mem0ai/mem0) | Apache-2.0 | *Agent memory layer*: remember/recall/forget with dedupe and relevance+recency scoring (`server/memory.js`). |
| [HY-Memory 2](https://github.com/Tencent-Hunyuan/Hy-Memory) (Tencent-Hunyuan) | Apache-2.0 | *Layered cognitive memory with conflict reconciliation*: typed memory layers (fact/preference/decision/correction) and correction supersede instead of silent contradiction. |
| [LlamaGuard](https://github.com/meta-llama/PurpleLlama) / [NeMo Guardrails](https://github.com/NVIDIA/NeMo-Guardrails) | Meta license / Apache-2.0 | *Input safety scanning*: every ingest is scanned and masked (`server/guardrails.js`); LLM-based guard optional as a future plugin. |
| [PocketBase](https://github.com/pocketbase/pocketbase) | MIT | *One-binary simplicity*: single JSON store, single `npm start`, single Docker volume — no external database or services required. |
| [PicoClaw](https://github.com/sipeed/picoclaw) / [ZClaw](https://github.com/hashangit/zclaw) / [OpenCLI](https://github.com/jackwener/OpenCLI) / [Paper2Agent](https://github.com/jmiao24/Paper2Agent) | Various open licenses | *Pattern study only* (ultra-light agents, any-source-to-tools) — not bundled; see [FOSS-FEASIBILITY.md](FOSS-FEASIBILITY.md) for per-project verdicts. |

## Related FOSS stack this product is designed to plug into

Self-host first: Ollama or any OpenAI-compatible runtime via LiteLLM/llamafile (local LLM),
Matrix/Synapse and Mattermost (messaging), Chatwoot (support inbox), SilverBullet (markdown
PKM), Docling (document conversion), n8n (workflow automation via `BWE_WEBHOOK_URL` events),
any OIDC provider (Google, Microsoft, LinkedIn, Keycloak, Authentik) for SSO, plus the local
markdown ecosystem (Obsidian, Joplin, Logseq, MarkText) for note ingestion and
Paperless-ngx-style OCR ingestion via tesseract.js.
