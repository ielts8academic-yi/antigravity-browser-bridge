# Antigravity Browser Bridge — Documentation

Welcome to the complete documentation for **Antigravity Browser Bridge**, a self-hosted **\$0 Cloudflare Workers + Durable Objects** relay and **Chrome/Brave Manifest V3** extension that lets **any Antigravity account** (Web App, Desktop App, CLI, IDE, or other MCP clients) browse, capture screenshots, fetch & analyze PDFs, and automate clicking/typing/forms in your local browser.

## Documentation Map

| Guide | What It Covers | Best For |
|---|---|---|
| **[Start in a New Chat (Runbook)](../START-IN-NEW-CHAT.md)** | Copy-paste handoff prompt + exact Option 1 + Option 4 step-by-step execution checklist (private GitHub repo, zero-CLI Cloudflare Git deploy, Chrome/Brave extension load, Antigravity Web App skill & Network Secrets, end-to-end verification) | Running the full setup in a fresh Antigravity Web App chat |
| **[Tab Groups & Visual Agent Cursor (v1.1.0)](tab-groups-and-agent-cursor.md)** | Smart Auto-Group policy & session persistence, optional task group names, Shadow DOM agent cursor/focus highlight, screenshot auto-hide, opt-in Follow Agent toggle, and `v1.0.0 → v1.1.0` reload checklist | Understanding, configuring, and verifying v1.1.0 UX features |
| **[Architecture & Design](architecture.md)** | System components, sequence diagrams, WebSocket Hibernation, binary chunked SQLite blob pipeline, Shadow DOM ref mapping, tab groups, and overlay lifecycle | Developers & technical overview |
| **[Setup & Deployment](setup-and-deployment.md)** | Policy checks, zero-CLI Cloudflare Git deploy (plus Wrangler CLI option), loading/reloading the extension in Chrome/Brave, multi-browser rooms, and connecting Antigravity Web App / other clients | First-time setup, upgrades & rollout |
| **[API, MCP & Tools Reference](api-and-tools-reference.md)** | Every HTTP endpoint, binary + JSON chunk upload formats, WebSocket message frames, close codes, all **20** MCP tools/actions, and the full `bridge-cli.mjs` command reference with recipes | Agent authors, CLI users, integrators |
| **[Security, Privacy & Limits](security-and-limits.md)** | Auth & token separation (`RELAY_TOKEN` vs `AGENT_TOKEN`), hardened denylist rules (`url-guard.js`), `file://` & `%PDF` protection, tab redaction, MV3 auto-detach, DLP notes, and exact Cloudflare free-tier limits | Security reviews & corporate laptops |
| **[Troubleshooting & Operations](troubleshooting.md)** | Symptom-to-fix table, HTTP/WS error lookup, PDF & React input quirks, tab-group/overlay edge cases, `wrangler tail` logging, updating, and uninstalling | Debugging & day-to-day maintenance |

## Recommended Reading Paths

- **Upgrading to v1.1.0 (Tab Grouping + Visual Agent Cursor)?** Start with **[Tab Groups & Visual Agent Cursor](tab-groups-and-agent-cursor.md)**.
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
├── .gitignore                         # Excludes node_modules, .wrangler, dist, bundles, *.zip
├── docs/                              # Modular documentation
│   ├── INDEX.md
│   ├── tab-groups-and-agent-cursor.md # v1.1.0 Smart Tab Groups & Visual Cursor guide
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
│       ├── index.ts                   # Auth, routing, REST API, sequential MCP /mcp (v1.4.0)
│       ├── hub.ts                     # BridgeHub DO (WS hibernation, evicted-socket guard, O(1) SQLite blobs)
│       └── tools.ts                   # 20 MCP tool schemas & descriptions
├── extension/                         # Zero-build Chrome/Brave MV3 extension (v1.4.0, Chrome 116+)
│   ├── manifest.json                  # 6 minimal MV3 permissions (tabs, tabGroups, scripting, debugger, storage, alarms)
│   ├── url-guard.js                   # Hardened, WeakMap-cached denylist (wrapper-scheme & DNS-dot safe)
│   ├── tab-groups.js                  # Smart Auto-Group + color cache + resilient per-tab ungroup fallback
│   ├── agent-overlay.js               # Closed Shadow DOM cursor overlay, fade sync & rAF first draw
│   ├── background.js                  # Service worker (execPageTool, group-colored overlay, data: PDF, safe badges, WS error polish)
│   ├── cdp.js                         # chrome.debugger helper (mouse buttons mask, DevTools-aware detachAll, keys, CSP-safe evalInPage)
│   ├── page-helpers.js                # On-demand isolated-world Shadow DOM & same-origin iframe traversal helper
│   ├── page-tools.js                  # Standalone tools using __agPageHelpers, cross-realm setters, maxTextChars: 0, chunked blob PDF
│   ├── popup.html / popup.css / popup.js # Dirty-safe popup sync, diffed log & async button locks
│   └── icons/icon{16,48,128}.png
├── tests/                             # Zero-dependency Node.js 22 unit test suite (node --test tests/*.test.mjs)
├── agent-kit/                         # Portable multi-account client tools
│   ├── bridge-cli.mjs                 # Zero-dependency Node.js 22 CLI (v1.3.0, --active | --background)
│   ├── mcp-stdio.mjs                  # Optional local stdio MCP proxy
│   ├── mcp_config.example.json        # Local App/CLI/IDE Streamable HTTP MCP snippet
│   ├── SKILL.md                       # Antigravity Web App-first skill definition
│   └── my-browser-bridge/             # Ready-to-upload Antigravity Skill folder
│       ├── SKILL.md
│       └── scripts/bridge-cli.mjs
└── bundles/                           # Generated locally (gitignored) for release zips
    ├── antigravity-browser-extension-v1.4.0.zip
    └── my-browser-bridge-skill-v1.3.0.zip
```
