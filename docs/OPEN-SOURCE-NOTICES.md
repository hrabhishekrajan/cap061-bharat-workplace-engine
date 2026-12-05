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

## Architecture patterns adopted from FOSS agents

| Project | License | Pattern adopted |
| --- | --- | --- |
| [Nod](https://github.com/n8n-io/nod) by n8n (fork `nod` in this org) | Apache-2.0 | *Autonomy with consent*: the engine acts on its own (connector pulls, auto-drafting, attention briefs) but **asks before it acts** on anything outbound — KPI publishing is always human-approved, and autonomous activity is limited to drafts, feed entries and webhook notifications. |
| [Vellum Assistant](https://github.com/vellum-ai/vellum-assistant) (fork `vellum-assistant` in this org) | MIT | *Proactive heartbeat*: a recurring cycle re-reads the workspace, looks for unfinished/due-soon work and surfaces an attention brief instead of waiting for the user. |
| [Goose](https://github.com/block/goose) (fork `goose` in this org) | Apache-2.0 | *Declarative skill registry*: the agent card and MCP tools expose discrete, documented skills rather than a monolithic chat endpoint. |
| [PocketPal AI](https://github.com/a-ghorbani/pocketpal-ai) (fork in this org) | MIT | *Local-first inference*: Ollama is the primary drafting engine; nothing leaves the machine, with the heuristic extractor as offline fallback. |

## Related FOSS stack this product is designed to plug into

Self-host first: Ollama (local LLM), Matrix/Synapse (messaging), Chatwoot (support inbox),
n8n (workflow automation via `BWE_WEBHOOK_URL` events), plus the markdown ecosystem
(Obsidian, Joplin, Logseq, MarkText) for note ingestion and Paperless-ngx-style OCR
ingestion via tesseract.js.
