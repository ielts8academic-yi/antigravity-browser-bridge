# Antigravity Browser Bridge — Documentation

Welcome to the complete documentation for **Antigravity Browser Bridge**, a self-hosted **\$0 Cloudflare Workers + Durable Objects** relay and **Chrome/Brave Manifest V3** extension that lets **any Antigravity account** (Web App, Desktop App, CLI, IDE, or other MCP clients) browse, capture screenshots, fetch & analyze PDFs, and automate clicking/typing/forms in your local browser.

## Documentation Map

| Guide | What It Covers | Best For |
|---|---|---|
| **[Start in a New Chat (Runbook)](../START-IN-NEW-CHAT.md)** | Copy-paste handoff prompt + exact Option 1 + Option 4 step-by-step execution checklist (private GitHub repo, zero-CLI Cloudflare Git deploy, Chrome/Brave extension load, Antigravity Web App skill & Network Secrets, end-to-end verification) | Running the full setup in a fresh Antigravity Web App chat |
| **[Architecture & Design](architecture.md)** | System components, sequence diagrams, WebSocket Hibernation, binary chunked SQLite blob pipeline, Shadow DOM ref mapping, and multi-room isolation | Developers & technical overview |
| **[Setup & Deployment](setup-and-deployment.md)** | Policy checks, zero-CLI Cloudflare Git deploy (plus Wrangler CLI option), loading the extension in Chrome/Brave, multi-browser rooms, and connecting Antigravity Web App / other clients | First-time setup & rollout |
| **[API, MCP & Tools Reference](api-and-tools-reference.md)** | Every HTTP endpoint, binary + JSON chunk upload formats, WebSocket message frames, close codes, all **18** MCP tools/actions, and the full `bridge-cli.mjs` command reference with recipes | Agent authors, CLI users, integrators |
| **[Security, Privacy & Limits](security-and-limits.md)** | Auth & token separation (`RELAY_TOKEN` vs `AGENT_TOKEN`), hardened denylist rules (`url-guard.js`), `file://` & `%PDF` protection, tab redaction, MV3 auto-detach, DLP notes, and exact Cloudflare free-tier limits | Security reviews & corporate laptops |
| **[Troubleshooting & Operations](troubleshooting.md)** | Symptom-to-fix table, HTTP/WS error lookup, PDF & React input quirks, `wrangler tail` logging, updating, and uninstalling | Debugging & day-to-day maintenance |

## Recommended Reading Paths

- **Starting in a fresh Antigravity Web App chat?** Open **[`START-IN-NEW-CHAT.md`](../START-IN-NEW-CHAT.md)** first — it has the exact copy-paste prompt and step-by-step checklist.
- **Want the complete all-in-one reference?** Read **[`DOCUMENTATION.md`](../DOCUMENTATION.md)** at the root of the archive.
- **Automating forms or analyzing PDFs from chat or CLI?** Read **[API, MCP & Tools Reference → Common Workflows](api-and-tools-reference.md#common-workflows)**.
- **Checking company IT/security compliance?** Read **[Security, Privacy & Limits](security-and-limits.md)** first.

## Project File Layout

```text
antigravity-browser-bridge/
├── START-IN-NEW-CHAT.md               # Copy-paste handoff prompt + Option 1 & 4 runbook
├── README.md                          # Quick-start overview
├── DOCUMENTATION.md                   # Single consolidated master documentation file
├── .gitignore                         # Excludes node_modules, .wrangler, dist
├── docs/                              # Modular documentation
│   ├── INDEX.md
│   ├── architecture.md
│   ├── setup-and-deployment.md
│   ├── api-and-tools-reference.md
│   ├── security-and-limits.md
│   └── troubleshooting.md
├── relay/                             # Cloudflare Worker + SQLite Durable Object
│   ├── package.json
│   ├── package-lock.json
│   ├── tsconfig.json
│   ├── wrangler.jsonc
│   └── src/
│       ├── index.ts                   # Auth, routing, REST API, Streamable HTTP /mcp
│       ├── hub.ts                     # BridgeHub DO (WS hibernation + SQLite binary blobs)
│       └── tools.ts                   # 18 MCP tool schemas & descriptions
├── extension/                         # Zero-build Chrome/Brave MV3 extension
│   ├── manifest.json
│   ├── url-guard.js                   # Hardened URL/domain/path/scheme denylist matcher
│   ├── background.js                  # Service worker (WS watchdog, denylist, dispatcher)
│   ├── cdp.js                         # chrome.debugger helper + session/alarm auto-detach
│   ├── page-tools.js                  # Standalone DOM + Shadow DOM snapshot & form helpers
│   ├── popup.html / popup.css / popup.js
│   └── icons/icon{16,48,128}.png
├── agent-kit/                         # Portable multi-account client tools
│   ├── bridge-cli.mjs                 # Zero-dependency Node.js 22 CLI
│   ├── mcp-stdio.mjs                  # Optional local stdio MCP proxy
│   ├── mcp_config.example.json        # Local App/CLI/IDE Streamable HTTP MCP snippet
│   ├── SKILL.md                       # Antigravity Web App-first skill definition
│   └── my-browser-bridge/             # Ready-to-upload Antigravity Skill folder
│       ├── SKILL.md
│       └── scripts/bridge-cli.mjs
└── bundles/                           # Convenience sub-archives inside the master zip
    ├── antigravity-browser-extension.zip  # Extension-only zip (unzip -> Load unpacked)
    └── my-browser-bridge-skill.zip        # Skill-only zip (upload to Plugins -> Skills)
```
