# Antigravity Browser Bridge — Documentation

Welcome to the complete documentation for **Antigravity Browser Bridge**, a self-hosted **\$0 Cloudflare Workers + Durable Objects** relay and **Chrome/Brave Manifest V3** extension that lets **any Antigravity account** (Web App, Desktop App, CLI, IDE, or other MCP clients) browse, capture screenshots, fetch & analyze PDFs, and automate clicking/typing/forms in your local browser.

## Documentation Map

| Guide | What It Covers | Best For |
|---|---|---|
| **[Start in a New Chat (Runbook)](#start-in-a-new-antigravity-web-app-chat-option-1--option-4-runbook)** | Copy-paste handoff prompt + exact Option 1 + Option 4 step-by-step execution checklist (private GitHub repo, zero-CLI Cloudflare Git deploy, Chrome/Brave extension load, Antigravity Web App skill & Network Secrets, end-to-end verification) | Running the full setup in a fresh Antigravity Web App chat |
| **[Architecture & Design](#architecture--design)** | System components, sequence diagrams, WebSocket Hibernation, binary chunked SQLite blob pipeline, Shadow DOM ref mapping, and multi-room isolation | Developers & technical overview |
| **[Setup & Deployment](#setup--deployment-guide)** | Policy checks, zero-CLI Cloudflare Git deploy (plus Wrangler CLI option), loading the extension in Chrome/Brave, multi-browser rooms, and connecting Antigravity Web App / other clients | First-time setup & rollout |
| **[API, MCP & Tools Reference](#api-mcp--tools-reference)** | Every HTTP endpoint, binary + JSON chunk upload formats, WebSocket message frames, close codes, all **18** MCP tools/actions, and the full `bridge-cli.mjs` command reference with recipes | Agent authors, CLI users, integrators |
| **[Security, Privacy & Limits](#security-privacy--limits)** | Auth & token separation (`RELAY_TOKEN` vs `AGENT_TOKEN`), hardened denylist rules (`url-guard.js`), `file://` & `%PDF` protection, tab redaction, MV3 auto-detach, DLP notes, and exact Cloudflare free-tier limits | Security reviews & corporate laptops |
| **[Troubleshooting & Operations](#troubleshooting--operations)** | Symptom-to-fix table, HTTP/WS error lookup, PDF & React input quirks, `wrangler tail` logging, updating, and uninstalling | Debugging & day-to-day maintenance |

## Recommended Reading Paths

- **Starting in a fresh Antigravity Web App chat?** Open **[`START-IN-NEW-CHAT.md`](#start-in-a-new-antigravity-web-app-chat-option-1--option-4-runbook)** first — it has the exact copy-paste prompt and step-by-step checklist.
- **Want the complete all-in-one reference?** Read **[`DOCUMENTATION.md`](#antigravity-browser-bridge--documentation)** at the root of the archive.
- **Automating forms or analyzing PDFs from chat or CLI?** Read **[API, MCP & Tools Reference → Common Workflows](#common-workflows)**.
- **Checking company IT/security compliance?** Read **[Security, Privacy & Limits](#security-privacy--limits)** first.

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

---

# Start in a New Antigravity Web App Chat (Option 1 + Option 4 Runbook)

This archive (`antigravity-browser-bridge-complete.zip`) contains the **audited, hardened, and tested** codebase plus all consolidated documentation for connecting **Antigravity Web App (`antigravity.google.com`)** to your live **Chrome** and/or **Brave** browser using a **\$0 Cloudflare Workers + SQLite Durable Objects** relay — with **zero local CLI or Desktop apps required on your PC**.

---

## How Multi-Account Setup Works (At a Glance)

### On Your 1st Antigravity Account (One-Time Setup)
1. **AI does the repo setup:** Upload `antigravity-browser-bridge-complete.zip` in a new chat and paste the prompt below — Antigravity creates your private GitHub repo (`antigravity-browser-bridge`) and pushes the clean code.
2. **You do 3 quick UI clicks** the AI cannot do for you:
   - **Cloudflare Dashboard** *(one time ever)*: Connect that private repo (**Workers & Pages → Create → Workers → Connect to Git**, Root directory: `relay`), deploy, and add secrets `RELAY_TOKEN` + `AGENT_TOKEN`.
   - **Chrome / Brave** *(one time per browser)*: Load `extension/` via **Developer mode → Load unpacked**, then paste your Relay URL + `RELAY_TOKEN` and click **Save & Connect**.
   - **Antigravity Web App**: Upload `bundles/my-browser-bridge-skill.zip` in **Plugins → Skills** and add `BRIDGE_URL` + Network Secret (`Authorization: Bearer <AGENT_TOKEN>`) in **Settings → Environments**.

### On Your 2nd, 3rd, or Any Other Antigravity Account (~60 Seconds Each)
- **Do NOT** redeploy Cloudflare, reload Chrome/Brave, or upload the full zip.
- Only repeat the Antigravity UI step in that account:
  1. Open **Plugins → Skills → + (Add Skill)** and upload **`bundles/my-browser-bridge-skill.zip`**.
  2. Open **Settings → Environments** and add:
     - **Environment variable:** `BRIDGE_URL` = your Worker URL *(plus optional `BRIDGE_ROOM`, e.g., `chrome` or `brave`)*
     - **Network Secret:** Allowed host = `<your-worker>.workers.dev`, Header = `Authorization: Bearer <AGENT_TOKEN>`
- Every chat and project in that account will automatically know how to control your live Chrome/Brave browser.

---

## Copy-Paste Prompt for Your 1st Antigravity Web App Chat

Upload `antigravity-browser-bridge-complete.zip` in a new Antigravity Web App chat (inside a project with your GitHub plugin connected) and paste this prompt:

```text
I uploaded antigravity-browser-bridge-complete.zip containing the already-audited and fixed Cloudflare Workers relay, Chrome/Brave MV3 extension, Antigravity Web App skill, and consolidated documentation.

Read START-IN-NEW-CHAT.md inside the zip and execute the 1st-account setup (Option 1 + Option 4) with me step by step:
1. Unzip the archive and verify the relay typecheck and JS syntax checks pass.
2. Create a new private GitHub repository named `antigravity-browser-bridge` under my personal GitHub account and push the clean project (excluding `node_modules/` and `bundles/`).
3. Guide me step by step through my 3 quick UI steps:
   - Connecting that private repo to Cloudflare Workers (Connect to Git, Root directory: `relay`) and setting `RELAY_TOKEN` and `AGENT_TOKEN` secrets in the Cloudflare Dashboard (zero local CLI).
   - Loading `extension/` into Chrome/Brave (`Load unpacked`) and configuring the Relay + Safety tabs.
   - Uploading `bundles/my-browser-bridge-skill.zip` to Antigravity Plugins → Skills and configuring `BRIDGE_URL` + Network Secrets in Settings → Environments.
4. Once I confirm the extension badge is green `ON`, run a live end-to-end smoke test (status, tabs, content, screenshot, detach).
```

---

## Pre-Flight Check (30 Seconds on Your PC)

Before deploying, confirm your browser permits unpacked extensions:
1. Open `chrome://extensions` (Chrome) or `brave://extensions` (Brave).
2. Confirm you can toggle **Developer mode** ON (top right) and click **Load unpacked**.
   - If Developer mode is greyed out, check `chrome://policy` / `brave://policy` — managed IT policies block custom extensions on that browser profile.

---

## Step-by-Step Execution Plan (Option 1 + Option 4)

### Step 1 — Push Clean Code to a New Private GitHub Repo *(Done by Antigravity in the New Chat)*
- Antigravity creates a new **private** GitHub repository (`antigravity-browser-bridge`) — kept strictly separate from any other personal/runner repos.
- Pushes `relay/`, `extension/`, `agent-kit/`, `docs/`, `README.md`, `DOCUMENTATION.md`, `START-IN-NEW-CHAT.md`, and `.gitignore` (never committing secrets, `node_modules/`, or zip archives).

### Step 2 — Deploy the Free Cloudflare Worker via Dashboard *(Zero Local CLI)*
1. Sign in to [Cloudflare Dashboard](https://dash.cloudflare.com/) (Workers **Free Plan** — **no credit card required**).
2. Go to **Workers & Pages → Create → Workers → Connect to Git**.
3. Authorize the Cloudflare GitHub App scoped **only** to your new private `antigravity-browser-bridge` repository.
4. Configure the build:
   - **Repository:** `antigravity-browser-bridge`
   - **Root directory:** `relay`
   - **Deploy command:** `npx wrangler deploy` (default)
5. Click **Deploy**. Wrangler automatically creates the SQLite-backed `BridgeHub` Durable Object (`migrations.tag = "v1"`, `new_sqlite_classes: ["BridgeHub"]`) and gives you a live URL:
   ```text
   https://antigravity-browser-bridge.<your-subdomain>.workers.dev
   ```
6. Open your deployed Worker → **Settings → Variables and Secrets → Add**:
   - Add Secret **`RELAY_TOKEN`** = a strong random 48-character hex/random string *(used by your Chrome/Brave extension)*.
   - Add Secret **`AGENT_TOKEN`** = a **different** strong random string *(used by Antigravity Web App so you can rotate/revoke agent access without touching Chrome/Brave)*.
   - *(Tip: never paste your chosen secret tokens into chat.)*
7. Verify in a browser tab that `https://antigravity-browser-bridge.<your-subdomain>.workers.dev/health` returns:
   ```json
   {"ok":true,"service":"antigravity-browser-bridge","configured":true}
   ```

### Step 3 — Load & Connect the Extension in Chrome / Brave *(On Your PC)*
1. Unzip `bundles/antigravity-browser-extension.zip` (or copy the `extension/` folder from this archive) into a **permanent** folder on your PC (do not delete it after loading).
2. Open `chrome://extensions` (or `brave://extensions`).
3. Toggle **Developer mode** ON → click **Load unpacked** → select the `extension/` folder containing `manifest.json`.
4. Pin **Antigravity Browser Bridge** to your toolbar and click its icon.
5. In the **Relay** tab:
   - **Relay URL:** `https://antigravity-browser-bridge.<your-subdomain>.workers.dev`
   - **Secret Token:** paste your **`RELAY_TOKEN`**
   - **Room Name:** leave `default` (or use `chrome` in Chrome and `brave` in Brave to connect both simultaneously)
   - Click **Save & Connect** → badge should turn green **`ON`**.
   - Click **Test** → should report *"Auth OK — extension is connected to this room."*
6. In the **Safety** tab:
   - Review the default Blocked Domains (`accounts.google.com`, `myaccount.google.com`, `chrome://`, `brave://`, `chrome-extension://`, `edge://`, `file://`).
   - Add your banking sites, password managers, personal webmail, and any restricted internal/SSO portals (one per line — supports bare domains, `https://host/path`, `host/path`, `scheme://`, and `*` wildcards).
   - Keep **Allow arbitrary JS eval** OFF unless explicitly needed, and keep **Auto-detach debugger** ON.
   - Click **Save Safety Settings**.

### Step 4 — Connect Antigravity Web App (`antigravity.google.com`)
> **Note:** On Antigravity Web App (Remote Agents), always use **Skill + `bridge-cli.mjs` + Network Secrets** (custom `mcp_config.json` is for local Antigravity App/CLI/IDE only).

1. **Install the personal skill** (works across **all** your Antigravity Web App projects & chats):
   - Open **Plugins → Skills → + (Add Skill)**.
   - Upload `bundles/my-browser-bridge-skill.zip` from this archive.
2. **Add your relay URL & hidden token** under **Settings → Environments** (global) or **Project Settings → Environment** (single project):
   - **Environment Variables:**
     - `BRIDGE_URL` = `https://antigravity-browser-bridge.<your-subdomain>.workers.dev`
     - `BRIDGE_ROOM` = `default` *(or `chrome` / `brave` if using custom rooms)*
   - **Network Secret (recommended — proxy-injected, never exposed inside the cloud VM):**
     - **Allowed host:** `antigravity-browser-bridge.<your-subdomain>.workers.dev`
     - **Auth / Header:** `Authorization: Bearer <AGENT_TOKEN>`
     - *(Setting the Network Secret also whitelists your Worker host outside Turbo mode.)*

### Step 5 — End-to-End Verification Checklist
In your Antigravity Web App chat, ask Antigravity to verify the connection:
1. **Live Status:** `node <skill-dir>/scripts/bridge-cli.mjs status` → confirms `connected: true`, `paused: false`, `browser: "Chrome"` or `"Brave"`, and live `activeTab`.
2. **Tab Listing & Denylist Redaction:** `tabs` → lists open tabs and confirms any denylisted tab shows `"[blocked by denylist]"` instead of leaking its URL/title.
3. **Read Page + Element Refs:** `content --tab <ID>` → returns page text, links, and `e1..eN` refs (including open Shadow DOM).
4. **Screenshot:** `screenshot --tab <ID> --out test-shot.jpg` → saves image and inspect with `view_file`.
5. **Cleanup:** `detach --tab <ID>` → clears Chrome/Brave's yellow debugging banner (also auto-detaches after 2 min idle).

---

## Fixes Already Applied & Verified in This Package

Every security flaw, reliability bug, and Web App integration gap identified during code review is already fixed in this archive:

| Area | Fix Included | Files |
|---|---|---|
| **DO Hibernation** | Clears the 8s WS auth `setTimeout` immediately on `auth_ok`/close/error (`WeakMap`) so Durable Objects hibernate immediately | `relay/src/hub.ts` |
| **Live Status & `lastSeen`** | `GET /api/status?live=1` & MCP `browser_status` return live `paused`, `allowEval`, `activeTab`; `lastSeen` updates on every `res` frame | `relay/src/hub.ts`, `relay/src/index.ts`, `agent-kit/bridge-cli.mjs` |
| **Faster Binary Chunk Uploads** | Supports raw `application/octet-stream` 512 KiB chunks with 3× concurrency + accurate retry size check (backward-compatible with JSON base64) | `relay/src/hub.ts`, `relay/src/index.ts`, `extension/background.js` |
| **Hardened Denylist Matching** | Fixed silent bypass on `https://host/path` and `host/path` rules; ReDoS-safe wildcards; `file://` blocked by default | `extension/url-guard.js`, `extension/background.js`, `extension/popup.html` |
| **PDF Security (`fetch_pdf`)** | Re-checks denylist **after** HTTP redirects (`fetched.url`), blocks non-`.pdf` `file://` URLs, and strictly requires `%PDF` magic bytes | `extension/background.js` |
| **Tab Action Protection** | Redacts denylisted tabs in `list_tabs`/`get_status`/redirected navigation; enforces denylist on `activate_tab`, `close_tab`, and every `wait_for` poll | `extension/background.js` |
| **MV3 Service Worker Resilience** | Promise-cached `ensureInit()` (fixes startup race), 55s `lastPongAt` zombie WS watchdog, session-storage + `chrome.alarms` debugger auto-detach | `extension/background.js`, `extension/cdp.js` |
| **Shadow DOM & Input Reliability** | Open Shadow DOM traversal in `page-tools.js`; clean click-then-clear flow in `type_text` | `extension/page-tools.js`, `extension/background.js` |
| **CLI Parser & Blob Cleanup** | Handles boolean flags before positional args, `--key=value`, and `--`; awaits blob `DELETE` with 4s timeout before exit | `agent-kit/bridge-cli.mjs` |
| **Antigravity Web App Skill** | Prioritizes `bridge-cli.mjs` with explicit `<skill-dir>/scripts/bridge-cli.mjs` path resolution and Network Secrets guidance | `agent-kit/SKILL.md`, `agent-kit/my-browser-bridge/SKILL.md` |

For full technical details, see **`DOCUMENTATION.md`** (single all-in-one reference) or the modular guides under **`docs/`**.

---

# Architecture & Design

Antigravity Browser Bridge solves a specific networking constraint: **cloud-hosted Antigravity Remote Agents** (at `antigravity.google.com`) run inside isolated cloud VMs that cannot open inbound connections to your laptop or local browser, and corporate policies often prevent installing desktop apps (`Antigravity App`, `agy` CLI, or VS Code extensions).

Instead of installing native desktop software, a lightweight **Manifest V3 extension** opens an **outbound** authenticated WebSocket to a small relay hosted on **your own Cloudflare Workers account**.

## High-Level Component Diagram

```mermaid
flowchart LR
    subgraph Laptop["Your Laptop (Chrome / Brave)"]
        EXT["MV3 Extension\n(background.js)"]
        CDP["chrome.debugger\n(cdp.js)"]
        DOM["Web Pages & PDFs\n(page-tools.js)"]
        EXT --> CDP --> DOM
        EXT --> DOM
    end

    subgraph CF["Your Cloudflare Account (Free Plan)"]
        WORKER["Cloudflare Worker\n(relay/src/index.ts)"]
        DO["BridgeHub Durable Object\n(relay/src/hub.ts)\nSQLite + WS Hibernation"]
        WORKER <--> DO
    end

    subgraph Agents["Any Antigravity Account / MCP Client"]
        WEB["Antigravity Web App\n(Remote Agent + Skill/CLI)"]
        MCP["MCP Client\n(App / IDE / CLI)"]
        STDIO["Local stdio wrapper\n(mcp-stdio.mjs)"]
        WEB -- "HTTPS /api/* + Bearer" --> WORKER
        MCP -- "POST /mcp (Streamable HTTP)" --> WORKER
        STDIO -- "POST /mcp" --> WORKER
    end

    EXT -- "Outbound WSS /ws (auth first)\n+ HTTPS chunk upload" --> WORKER
```

## Why This Works Across Multiple Antigravity Accounts

The relay URL (`https://antigravity-browser-bridge.<subdomain>.workers.dev`) and secret tokens live inside **your** Cloudflare account rather than inside any Antigravity account or conversation:

- Any Antigravity account can talk to the relay using `Authorization: Bearer <TOKEN>` (via remote MCP, environment variables, or host-scoped **Network Secrets**).
- Multiple browsers or laptops can share the same Worker deployment safely by specifying distinct **room names** (each room maps deterministically to its own isolated Durable Object instance via `env.BRIDGE_HUB.idFromName(room)`).

## Core Mechanisms

### 1. WebSocket Hibernation + Zero-Wake Keepalive

Standard Workers cannot hold long-lived WebSocket state across isolate evictions, and standard Durable Object WebSockets (`ws.accept()`) bill wall-clock duration for the entire connection lifetime.

`BridgeHub` (`relay/src/hub.ts`) uses Cloudflare's **WebSocket Hibernation API**:

1. Incoming `/ws` connections are accepted with `this.ctx.acceptWebSocket(server, ["ext"])`.
2. Connection metadata (`authenticated`, `room`, `connectedAt`, `lastSeen`, `authDeadline`, `browserInfo`) is saved via `server.serializeAttachment(...)` so it survives hibernation.
3. The constructor registers:
   ```ts
   this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
   ```
4. The extension sends raw text `"ping"` every **20 seconds**. That keeps Chrome/Brave's MV3 service worker awake while Cloudflare responds `"pong"` **at the edge without waking the Durable Object**. The extension also tracks `lastPongAt` and forces a clean reconnect if no pong/message arrives for **55 seconds** (recovering cleanly from laptop sleep or Wi-Fi switches).
5. On `auth_ok`, `BridgeHub` immediately cancels its 8-second auth timeout timer so the Durable Object becomes eligible for hibernation right away.
6. A backup `chrome.alarms` schedule (`ag-keepalive`, every `0.5` minutes) wakes and reconnects automatically if the browser ever kills the service worker or stalls the socket.

### 2. Auth-First WebSocket Handshake

Browser `WebSocket` constructors cannot attach custom `Authorization` headers. Rather than putting secrets in URL query parameters (`?token=...`, which can leak into logs), the relay authenticates via the **first JSON frame**:

```mermaid
sequenceDiagram
    participant E as Extension (background.js)
    participant W as Worker (index.ts)
    participant D as BridgeHub DO (hub.ts)

    E->>W: WSS Upgrade GET /ws?room=default
    W->>D: Forward upgrade to idFromName("default")
    D-->>E: 101 Switching Protocols (unauthenticated, 8s deadline)
    E->>D: {"type":"auth","token":"...","browserInfo":{...}}
    D->>D: Clear 8s auth timer + SHA-256 constant-time compare vs RELAY_TOKEN
    alt Valid token
        D->>D: Close any previous socket in room (code 4000)
        D-->>E: {"type":"auth_ok","room":"default","serverTime":...}
    else Invalid / timeout
        D-->>E: {"type":"auth_error","error":"Invalid RELAY_TOKEN"}
        D--xE: Close (code 4001)
    end
```

### 3. Command Execution Lifecycle

1. An agent calls either `POST /api/command` (from `bridge-cli.mjs` on Antigravity Web App) or `POST /mcp` (`tools/call` on local MCP clients) with `{ action, params, timeoutMs }`.
2. `index.ts` verifies the bearer token (`AGENT_TOKEN` if configured, otherwise `RELAY_TOKEN`) and forwards the request to the room's `BridgeHub` Durable Object.
3. `BridgeHub.sendCommand` generates a UUID `id`, registers a promise in `this.pending`, and sends `{ type: "cmd", id, action, params }` down the newest authenticated extension socket.
4. `background.js` checks the pause flag and hardened domain/URL denylist (`url-guard.js`), executes the handler (via `chrome.tabs`, `chrome.scripting.executeScript`, or `chrome.debugger`), records the entry in the Activity Log, and sends `{ type: "res", id, ok, data, error }`.
5. `BridgeHub` updates `lastSeen`, resolves the matching promise, and returns JSON (or MCP content blocks) to the agent.

### 4. Element Reference Mapping (`e1`, `e2`, ...) + Shadow DOM Support

To avoid brittle CSS selectors and keep token usage small, `pageSnapshot` in `extension/page-tools.js` walks both the document **and open Shadow DOM roots**, scans visible interactive elements (`a`, `button`, `input`, `select`, `textarea`, ARIA buttons/links/checkboxes/radios/comboboxes/tabs, `[contenteditable="true"]`), stores them inside `window.__agRefs` (a `Map` in the extension's isolated execution context), and returns compact metadata (`ref`, `tag`, `role`, `type`, `label`, `inViewport`, `value`/`checked`/`href`).

When the agent calls `click`, `type_text`, `select_option`, `fill_form`, or `scroll` with `ref: "e5"`, `pageResolveTarget` scrolls the exact DOM node into view and computes its center `(x, y)` coordinates for `chrome.debugger` mouse/keyboard dispatch.

> Because `window.__agRefs` lives in page memory, refs reset whenever the page reloads or navigates. Always call `content` / `browser_get_page_content` after navigation or major DOM changes.

### 5. Trusted Input, Screenshot Modes & MV3-Safe Auto-Detach

- **Fast path for visible screenshots (`fullPage: false` on the active tab):** Uses `chrome.tabs.captureVisibleTab` — instant and does **not** trigger Chrome's yellow debugging banner.
- **Full-page / background-tab screenshots:** Uses `chrome.debugger` `Page.captureScreenshot` (with `Page.getLayoutMetrics` + `captureBeyondViewport: true`, capped at `2560 × 12000` CSS pixels).
- **Clicks, typing, and keyboard shortcuts:** Uses `chrome.debugger` (`Input.dispatchMouseEvent`, `Input.insertText`, `Input.dispatchKeyEvent`). Because CDP produces browser-trusted events, React, Vue, Angular, Radix, MUI, and native HTML controls respond identically to a human user.
- **MV3-resilient cleanup:** `cdp.js` persists attached tab IDs in `chrome.storage.session`, checks `chrome.debugger.getTargets()` on `detachAll`, and backs the 2-minute idle timer with `chrome.alarms` (`ag-detach-<tabId>`) so the yellow debugging banner still clears even if Chrome restarts the service worker.

### 6. Concurrent Binary Chunked PDF & Large Screenshot Pipeline (Zero R2 Required)

Chrome's built-in PDF viewer is sandboxed, so extensions cannot scrape text directly from its rendered DOM. Instead, `fetch_pdf` fetches the actual PDF binary using your browser session's cookies, re-checks the denylist after redirects, verifies the `%PDF` magic header, and streams 512 KiB raw binary chunks (up to 3 concurrent requests) through DO SQLite — avoiding Cloudflare R2 (which requires a billing method):

```mermaid
sequenceDiagram
    participant A as Agent / CLI / MCP
    participant W as Worker (index.ts)
    participant D as BridgeHub SQLite DO
    participant E as Extension (background.js)

    A->>W: fetch_pdf (tabId or url)
    W->>D: /internal/command
    D->>E: WS cmd: fetch_pdf
    Note over E: 1) Check tab URL (or PDF viewer src/file param)<br/>2) Detect embedded <embed>/<object>/<iframe> PDF<br/>3) Fetch bytes with credentials: "include" (in-page for blob:)<br/>4) Re-check denylist on final redirected URL + verify %PDF header
    loop 512 KiB raw binary chunks (3x concurrency, up to 3 retries)
        E->>W: POST /api/blob/:blobId/chunk (application/octet-stream)
        W->>D: INSERT raw BLOB into blob_chunks
    end
    E-->>D: WS res: {blobId, mimeType, filename, sizeBytes, isPdf: true}
    D-->>W: Metadata
    W-->>A: Metadata + downloadUrl (/api/blob/:blobId)
    A->>W: GET /api/blob/:blobId (Bearer token)
    W->>D: ReadableStream chunk-by-chunk
    D-->>A: Raw PDF binary stream
    A->>W: DELETE /api/blob/:blobId (awaited cleanup)
```

For screenshots larger than **400,000 base64 characters** (~300 KB raw), the extension uses the same binary chunked upload pipeline:

- Over **CLI (`bridge-cli.mjs`)**, the CLI downloads the binary directly to disk and awaits `DELETE` cleanup (4s timeout).
- Over **MCP (`/mcp`)**, `index.ts` reads the blob back via `/internal/blob/:blobId?format=base64`, returns it as a native MCP `{ type: "image", data, mimeType }` block, and immediately deletes the temporary blob.
- Any unclaimed blob is automatically purged by `BridgeHub.alarm()` after **30 minutes**.

---

# Setup & Deployment Guide

Follow these steps to deploy your free Cloudflare relay, load the extension in Chrome or Brave, and connect one or more Antigravity accounts.

## Prerequisites Checklist

Before spending time deploying, confirm these two items on your laptop:

1. **Unpacked extensions are allowed:** Open `chrome://extensions` (or `brave://extensions`) and verify you can toggle **Developer mode** ON and see **Load unpacked**.
   - Check `chrome://policy` (or `brave://policy`) if Developer mode is greyed out — `ExtensionInstallBlocklist: ["*"]` or disabled developer mode means IT blocks custom extensions.
2. **One-time deploy environment:** You need Node.js (v18+, v22 recommended) and a free **Cloudflare** account (**no credit card required**) to run `npx wrangler deploy` once. This can be a personal laptop, GitHub Codespace, or any shell where you can sign in to Cloudflare.

---

## Step 1: Deploy the Cloudflare Workers Relay

You can deploy the free Cloudflare Worker **without installing any CLI on your PC** (Option 1A) or with Wrangler CLI (Option 1B).

### Option 1A — Zero-CLI Deploy via Cloudflare Dashboard + GitHub (Recommended if you can't install CLIs)

1. Push `relay/` to a private GitHub repository (or have Antigravity create/push it for you).
2. In the **Cloudflare Dashboard** (free account, no credit card required), go to **Workers & Pages → Create → Workers → Connect to Git**.
3. Select your repository, set **Root directory** to `relay` (if nested), leave the deploy command as `npx wrangler deploy`, and deploy.
4. Once deployed, note your live URL:
   `https://antigravity-browser-bridge.<your-subdomain>.workers.dev`
5. Go to **Worker → Settings → Variables and Secrets → Add**:
   - Add a **Secret** named `RELAY_TOKEN` (paste a strong random 48-char hex string).
   - *(Recommended)* Add a second **Secret** named `AGENT_TOKEN` (different random string) so you can rotate or revoke agent access without reconfiguring Chrome/Brave.

### Option 1B — Deploy Once via Wrangler CLI

Unzip `antigravity-browser-bridge-fixed.zip` and open `relay/` on any machine with Node.js (v18+, v22 recommended):

```bash
cd relay
npm install
npx wrangler login
npx wrangler deploy
```

Wrangler automatically creates the `BridgeHub` SQLite-backed Durable Object (`migrations.tag = "v1"`, `new_sqlite_classes: ["BridgeHub"]`) and prints your live HTTPS URL.

Set your secrets:

```bash
openssl rand -hex 24
npx wrangler secret put RELAY_TOKEN
# Optional separate key for AI agents:
npx wrangler secret put AGENT_TOKEN
```

Verify the relay is reachable and configured:

```bash
curl https://antigravity-browser-bridge.<your-subdomain>.workers.dev/health
# Expected: {"ok":true,"service":"antigravity-browser-bridge","configured":true}
```

When `AGENT_TOKEN` is set:

| Endpoint | Accepted Token |
|---|---|
| `/ws` (extension socket) | `RELAY_TOKEN` only |
| `POST /api/blob/:blobId/chunk` (extension upload) | `RELAY_TOKEN` only |
| `GET /api/status` (read-only status + popup Test button) | `RELAY_TOKEN` or `AGENT_TOKEN` |
| `POST /api/command`, `GET/DELETE /api/blob/:blobId`, `/mcp` | `AGENT_TOKEN` only |

---

## Step 2: Load the Extension in Chrome or Brave

1. Unzip `antigravity-browser-extension.zip` to a permanent folder (Chrome/Brave loads directly from this folder — do not delete it after loading).
2. Open `chrome://extensions` (or `brave://extensions`).
3. Toggle **Developer mode** ON (top right).
4. Click **Load unpacked** and select the `extension/` folder (the directory containing `manifest.json`).
5. *(Optional — local PDF files only)* By default, `file://` is blocked in the extension's Safety denylist. Only if you intentionally want local PDFs fetched: remove `file://` from Safety → Blocked Domains **and** enable **Allow access to file URLs** in `chrome://extensions` → Details. (`fetch_pdf` still enforces `.pdf` + `%PDF` magic-byte checks.)
6. Pin the extension icon to your toolbar so you can see its status badge at a glance:
   - Green `ON` — connected and ready
   - Amber `...` — connecting
   - Amber `||` — paused
   - Red `!` — auth error or connection failure
   - Blank — disconnected

### Configure the Popup

Click the extension icon → open the **Relay** tab:

- **Relay URL:** `https://antigravity-browser-bridge.<your-subdomain>.workers.dev` (trailing slashes are trimmed automatically)
- **Secret Token:** paste your `RELAY_TOKEN` (use **Show** to double-check)
- **Room Name:** leave `default`, or pick a label such as `chrome` or `brave` (1–64 chars: `a-z`, `0-9`, `_`, `-`)
- Click **Save & Connect**.
- Click **Test** to verify HTTP authentication against `/api/status`.

#### Popup Tabs Overview

- **Relay:** URL, token, room, Save & Connect, Test.
- **Safety:** Editable Domain / URL Prefix Denylist (one rule per line; supports bare domains, `https://host/path`, `host/path`, `scheme://`, and `*` wildcards), **Allow arbitrary JS eval** toggle (default OFF), and **Auto-detach debugger** toggle (default ON, 2 min idle, MV3 alarm-backed).
- **Activity:** Last 25 commands with timestamp, duration, ok/error status, and target summary.
- **Share:** Copy-ready **Remote MCP Config**, **CLI / Env Variables**, and **curl Status Check** snippets with token placeholder.

### Connecting Chrome AND Brave at the Same Time

1. In Chrome, set **Room Name** to `chrome` and click **Save & Connect**.
2. In Brave, set **Room Name** to `brave` and click **Save & Connect**.
3. Target each browser from any agent using `BRIDGE_ROOM=brave` in env vars (or `?room=brave` on `/mcp`).

---

## Step 3: Connect Antigravity Web App (or Other Clients)

### Option A — Antigravity Web App (`antigravity.google.com` Remote Agents — Recommended for Web)

> **Important:** Antigravity Web App runs Remote Agents in a cloud Linux VM and does **not** load local `~/.gemini/config/mcp_config.json` files. Use the Skill + `bridge-cli.mjs` + **Network Secrets** path below.

1. **Install the skill** in your Antigravity account (choose either):
   - **Personal Skill (works across all projects):** Open **Plugins → Skills → + (Add Skill)** and upload `my-browser-bridge-skill.zip` (or the `agent-kit/my-browser-bridge/` folder).
   - **Repository Skill (per project):** Commit `agent-kit/my-browser-bridge/` to `.agents/skills/my-browser-bridge/` in your attached GitHub repository.
2. **Configure credentials** under **Settings → Environments** (global) or **Project Settings → Environment** (per project):
   - Add **Environment variable:**
     - `BRIDGE_URL` = `https://antigravity-browser-bridge.<your-subdomain>.workers.dev`
     - `BRIDGE_ROOM` = `default` *(optional; e.g., `chrome` or `brave`)*
   - Add **Network secret** *(recommended — token is injected by Antigravity's outbound proxy and never exposed inside the VM)*:
     - Allowed host: `antigravity-browser-bridge.<your-subdomain>.workers.dev`
     - Inject header: `Authorization: Bearer <AGENT_TOKEN_OR_RELAY_TOKEN>`
   - *(Alternative if you don't use Network Secrets: set `BRIDGE_TOKEN` as an Environment variable.)*
3. In chat, ask in plain language (e.g., *"Check my open Brave tab, fill the contact form, take a screenshot, and summarize the linked PDF"*). Antigravity loads `my-browser-bridge` and calls `scripts/bridge-cli.mjs`.

> **Note:** Outside Turbo mode, outbound traffic from Remote Agents is restricted to allowed hosts—configuring your Worker hostname in **Network Secrets** automatically allows outbound requests to it.

### Option B — Remote Streamable HTTP MCP (Local Antigravity App, CLI, or IDE only)

Works on local Antigravity App, Antigravity CLI, Antigravity IDE, and any external client supporting Streamable HTTP MCP servers:

1. In Antigravity App, open **Plugins → Installed → MCP Servers → Add MCP Server (+) → + Custom** (or edit `~/.gemini/config/mcp_config.json` / `<workspace>/.agents/mcp_config.json`).
2. Enter:
   - **Server URL:** `https://antigravity-browser-bridge.<your-subdomain>.workers.dev/mcp` *(append `?room=brave` for a non-default room)*
   - **Extra Header:** `Authorization` = `Bearer <AGENT_TOKEN_OR_RELAY_TOKEN>`
3. Or paste the raw JSON config (based on `agent-kit/mcp_config.example.json`):

```json
{
  "mcpServers": {
    "my-browser": {
      "serverUrl": "https://antigravity-browser-bridge.<your-subdomain>.workers.dev/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_TOKEN_HERE"
      }
    }
  }
}
```

### Option C — Local stdio MCP Proxy (`agent-kit/mcp-stdio.mjs`)

For local Antigravity CLI, App, or IDE setups that prefer stdio transport:

```json
{
  "mcpServers": {
    "my-browser": {
      "command": "node",
      "args": ["/absolute/path/to/agent-kit/mcp-stdio.mjs"],
      "env": {
        "BRIDGE_URL": "https://antigravity-browser-bridge.<your-subdomain>.workers.dev",
        "BRIDGE_TOKEN": "YOUR_TOKEN_HERE",
        "BRIDGE_ROOM": "default"
      }
    }
  }
}
```

### Option D — Any Other MCP Client or Plain `curl`

Any tool supporting JSON-RPC 2.0 over Streamable HTTP (`/mcp`) or plain HTTP `POST /api/command` works out of the box. See [API, MCP & Tools Reference](api-and-tools-reference.md).

---

## Updating, Monitoring & Uninstalling

### Update the Worker relay

```bash
cd relay
npm run typecheck
npx wrangler deploy
```

Existing `RELAY_TOKEN` / `AGENT_TOKEN` secrets are preserved across deploys.

### Reload the extension after edits

Open `chrome://extensions` (or `brave://extensions`) and click the **Reload (↻)** icon on the Antigravity Browser Bridge card. It reconnects automatically using your saved settings.

### Stream live relay logs

```bash
cd relay
npx wrangler tail
```

### Rotate tokens

```bash
npx wrangler secret put RELAY_TOKEN
# or
npx wrangler secret put AGENT_TOKEN
```

Rotation takes effect immediately. Update the extension popup (for `RELAY_TOKEN`) or your Antigravity Network Secret / MCP header (for `AGENT_TOKEN`).

### Completely uninstall / delete

1. Delete the Worker from Cloudflare: `npx wrangler delete` (inside `relay/`), or remove it in the Cloudflare dashboard under **Workers & Pages**.
2. Remove the extension at `chrome://extensions` / `brave://extensions`.
3. Remove the skill/MCP entry from any Antigravity account you connected.

---

# API, MCP & Tools Reference

Complete protocol and tool specification verified against `relay/src/index.ts`, `relay/src/hub.ts`, `relay/src/tools.ts`, `extension/background.js`, and `agent-kit/bridge-cli.mjs`.

---

## Authentication & Room Selection

### HTTP Authentication Headers

All endpoints except `GET /` and `GET /health` require a bearer token via either header:

```http
Authorization: Bearer <TOKEN>
```
or
```http
X-Bridge-Token: <TOKEN>
```

Tokens are never read from HTTP URL query parameters.

- If only `RELAY_TOKEN` is configured, it is accepted for both extension and agent endpoints.
- If `AGENT_TOKEN` is also configured:
  - Extension routes (`/ws`, `POST /api/blob/:blobId/chunk`) require `RELAY_TOKEN`.
  - Agent routes (`POST /api/command`, `GET/DELETE /api/blob/:blobId`, `POST /mcp`) require `AGENT_TOKEN`.
  - `GET /api/status` accepts either token so the extension popup's **Test** button continues working.

### Room Selection

Specify a room using either header or query parameter (defaults to `"default"`):

- Header: `X-Bridge-Room: chrome`
- Query: `?room=chrome`
- Allowed characters (`ROOM_RE`): `^[a-zA-Z0-9_-]{1,64}$` (invalid names return HTTP `400`).

---

## HTTP Endpoints

| Method & Path | Auth Role | Purpose | Common Status Codes |
|---|---|---|---|
| `GET /` | Public | Minimal HTML status/info page | `200` |
| `GET /health` | Public | `{ "ok": true, "service": "antigravity-browser-bridge", "configured": boolean }` | `200` |
| `GET /ws` | WS auth frame (`RELAY_TOKEN`) | WebSocket upgrade for Chrome/Brave extension | `101`, `426`, `429`, `503` |
| `GET /api/status` | `RELAY_TOKEN` or `AGENT_TOKEN` | Room connection status & browser metadata (append `?live=1` to also query `paused`, `allowEval`, and redacted `activeTab` from the extension) | `200`, `400`, `401`, `503` |
| `POST /api/command` | Agent | Send a command to the connected extension and await its result | `200`, `400`, `401`, `502`, `503`, `504` |
| `POST /api/blob/:blobId/chunk` | Extension (`RELAY_TOKEN`) | Upload a raw binary (`application/octet-stream`) or legacy base64 JSON chunk of a PDF/screenshot (30 min TTL) | `200`, `400`, `401`, `409`, `413` |
| `GET /api/blob/:blobId` | Agent | Stream binary blob (or JSON base64 with `?format=base64`, max 5 MiB) | `200`, `401`, `404`, `409`, `413` |
| `DELETE /api/blob/:blobId` | Agent | Delete a blob and its chunks immediately | `200`, `401` |
| `POST /mcp` | Agent | Stateless Streamable HTTP MCP endpoint (JSON-RPC 2.0, single or batch) | `200`, `202`, `400`, `401` |
| `GET /mcp` | None | Returns `"Use POST for Streamable HTTP MCP requests."` | `405` |
| `DELETE /mcp` | None | No-op session close response | `204` |

### HTTP Status Code Meanings

- **`401 Unauthorized`** — Missing or invalid token.
- **`409 Conflict`** — Blob `total_chunks` mismatch or attempting to download an incomplete blob.
- **`413 Payload Too Large`** — Chunk > 1 MiB, total blob > 30 MiB, or `?format=base64` blob > 5 MiB.
- **`426 Upgrade Required`** — Non-WebSocket request sent to `/ws`.
- **`429 Too Many Requests`** — More than 5 unauthenticated WebSocket handshakes pending in the same room.
- **`502 Bad Gateway`** — Extension connected, but returned `{ ok: false, error: "..." }` (e.g., element not found, denylist block, paused, non-PDF response).
- **`503 Service Unavailable`** — Either `RELAY_TOKEN` secret is not set on the Worker, or no extension is currently connected to the requested room.
- **`504 Gateway Timeout`** — Extension did not reply within `timeoutMs` (clamped between `1000` and `120000` ms; default `45000` ms, or `90000` ms for `fetch_pdf` over MCP).

### REST Example (`POST /api/command`)

Request:
```json
{
  "action": "click",
  "params": { "ref": "e5" },
  "timeoutMs": 45000
}
```

Success response (`200`):
```json
{
  "ok": true,
  "data": {
    "clicked": true,
    "x": 612,
    "y": 420,
    "target": { "found": true, "x": 612, "y": 420, "tag": "button", "text": "Submit" },
    "url": "https://example.com/form"
  }
}
```

Blob upload request (`POST /api/blob/:blobId/chunk`, where `blobId` matches `^[a-zA-Z0-9_-]{8,80}$`):
- **Preferred (raw binary — used by the extension):**
  - `Content-Type: application/octet-stream`
  - Headers: `X-Chunk-Index`, `X-Chunk-Total`, `X-Blob-Mime`, `X-Blob-Filename` (URI-encoded)
  - Body: raw chunk bytes (default 512 KiB, max 1 MiB)
- **Legacy JSON fallback:**
```json
{
  "index": 0,
  "total": 3,
  "mimeType": "application/pdf",
  "filename": "report.pdf",
  "data": "<base64 chunk>"
}
```

---

## WebSocket Protocol (`/ws`)

All JSON messages are UTF-8 text frames. Binary frames close the socket with code `4003`.

| Direction | Frame | Meaning |
|---|---|---|
| Extension → Relay | `"ping"` (plain text) | Keepalive answered by Cloudflare edge with `"pong"` (no DO wake); extension reconnects if no pong for 55s |
| Relay → Extension | `"pong"` (plain text) | Edge auto-response to `"ping"` |
| Extension → Relay | `{"type":"auth","token":"...","browserInfo":{...}}` | Must be sent within **8 seconds** of connect |
| Relay → Extension | `{"type":"auth_ok","room":"default","serverTime":1766...}` | Auth accepted; auth timer cleared immediately; older socket in room closed with `4000` |
| Relay → Extension | `{"type":"auth_error","error":"Invalid RELAY_TOKEN"}` | Sent right before closing with `4001` |
| Extension → Relay | `{"type":"heartbeat"}` | Updates `lastSeen` timestamp in attachment (`res` frames also refresh `lastSeen`) |
| Relay → Extension | `{"type":"cmd","id":"<uuid>","action":"...","params":{...}}` | Dispatches an action to the extension |
| Extension → Relay | `{"type":"res","id":"<uuid>","ok":true,"data":{...}}` | Action result (`error` string when `ok: false`) |

### WebSocket Close Codes

| Code | Reason | Extension Behavior |
|---|---|---|
| `1000` | User disconnect | Stays disconnected |
| `4000` | Replaced by newer connection | Previous tab/socket replaced cleanly |
| `4001` | Auth timeout / missing state / invalid token | Stops retrying, sets red `!` badge (`auth_error`) |
| `4002` | Keepalive watchdog timeout (client-initiated) | Reconnects with exponential backoff |
| `4003` | Text JSON frames required | Closes non-text sender |

---

## MCP Protocol (`/mcp`)

Supported `protocolVersion` values: `2024-11-05`, `2025-03-26` (default), `2025-06-18`.

Supported JSON-RPC 2.0 methods:

- `initialize` — Returns server info (`antigravity-browser-bridge` `1.0.0`), `capabilities: { tools: {} }`, and usage instructions.
- `notifications/initialized` (or any notification without `id`) — Returns HTTP `202` with empty body.
- `ping` — Returns `{}`.
- `tools/list` — Returns all 18 tool schemas from `relay/src/tools.ts`.
- `tools/call` — Dispatches to `BridgeHub`:
  - `browser_status` queries `/internal/status?live=1`, returning DO connection state plus live `paused`, `allowEval`, and redacted `activeTab`.
  - `browser_screenshot` returns a text metadata block **plus** a native MCP `{ type: "image", data, mimeType }` block (fetching and deleting any temporary blob automatically).
  - `browser_fetch_pdf` enriches the returned JSON with `downloadUrl` (`<origin>/api/blob/:blobId[?room=...]`) and download instructions.
  - Action failures return `{ isError: true, content: [{ type: "text", text: "<error>" }] }`.

---

## All 18 MCP Tools / Extension Actions

| MCP Tool Name | Internal Action | Parameters (`*` = required) | Debugger Banner? | Notes |
|---|---|---|---|---|
| `browser_status` | `get_status` | *(none)* | No | Works even when paused; returns `connected`, `paused`, `allowEval`, browser name, and `activeTab` (redacted if denylisted) |
| `browser_list_tabs` | `list_tabs` | *(none)* | No | Lists all open tabs across windows; denylisted tabs have `title` and `url` redacted (`blocked: true`) |
| `browser_open_tab` | `open_tab` | `url*`, `active` (`true`), `waitForLoad` (`true`) | No | Allows `http://` and `https://` only; checked against denylist before open and redacted if redirected onto a blocked domain |
| `browser_navigate` | `navigate` | `url*`, `tabId`, `waitForLoad` (`true`) | No | Checks both current tab and destination URL against denylist; waits up to 20s and redacts if redirected onto a blocked domain |
| `browser_activate_tab` | `activate_tab` | `tabId*` | No | Brings allowed tab and its window to front (blocked on denylisted tabs) |
| `browser_close_tab` | `close_tab` | `tabId*` | No | Detaches debugger if attached, then closes allowed tab (blocked on denylisted tabs) |
| `browser_get_page_content` | `get_page_content` | `tabId`, `maxTextChars` (`20000`, 500–80000), `includeLinks` (`true`), `includeInteractive` (`true`) | No | Scans document + open Shadow DOM; returns `title`, `url`, `viewport`, `headings` (max 40), `text`, `textTruncated`, `links` (max 60), `interactive` (max 150 with `e1`..`eN` refs, password values redacted), and `pdfEmbeds` |
| `browser_screenshot` | `screenshot` | `tabId`, `fullPage` (`false`), `format` (`"jpeg"` \| `"png"`), `quality` (`75`, 20–95) | Visible active tab: **No**; Full-page / background tab: **Yes** | Captures beyond viewport up to `2560 × 12000` CSS px; uploads via binary chunks if > 400k base64 chars |
| `browser_click` | `click` | `tabId`, `ref`, `selector`, `text`, `x`, `y`, `button` (`"left"` \| `"right"` \| `"middle"`), `clickCount` (`1`–`3`) | Yes | Scrolls target to center first (supports open Shadow DOM); dispatches `mouseMoved` + `mousePressed` + `mouseReleased` |
| `browser_type` | `type_text` | `text*`, `tabId`, `ref`, `selector`, `clear` (`false`), `pressEnter` (`false`) | Yes | Clicks target to focus, optionally sends `Ctrl/Cmd+A` + `Backspace`, types via `Input.insertText` |
| `browser_press_key` | `press_key` | `key*`, `tabId` | Yes | Supports `Enter`, `Tab`, `Escape`/`Esc`, `Backspace`, `Delete`, `Space`, arrows, `Home`, `End`, `PageUp`, `PageDown`, and combos like `Control+a`, `Meta+k`, `Shift+Tab` |
| `browser_select_option` | `select_option` | `value*`, `tabId`, `ref`, `selector` | No | Matches `<select>` by value, exact label (case-insensitive), or substring; uses native setter + `input`/`change` events |
| `browser_fill_form` | `fill_form` | `fields*` (`[{ ref, selector, type, value }]`), `tabId`, `submitRef`, `submitSelector` | Only if `submitRef`/`submitSelector` set | Fills text, textarea, contenteditable, select, checkbox, and radio fields in one round-trip, then optionally clicks submit |
| `browser_scroll` | `scroll` | `tabId`, `direction` (`"down"` \| `"up"` \| `"top"` \| `"bottom"`), `amount` (`600`), `ref`, `selector` | No | Returns `{ ok, scrollX, scrollY, innerHeight, scrollHeight }` |
| `browser_wait_for` | `wait_for` | `tabId`, `selector`, `text`, `urlIncludes`, `timeoutMs` (`15000`, 500–60000) | No | Polls every 400 ms (re-checking denylist on every iteration) until all specified conditions match |
| `browser_fetch_pdf` | `fetch_pdf` | `tabId`, `url`, `maxBytes` (`26214400` = 25 MiB, max 29 MiB) | No | Discovers PDF URL (handles Chrome PDF viewer, embedded PDFs, `blob:` URLs); re-checks denylist after redirects; **strictly requires `%PDF` magic header**; uploads 512 KiB raw binary chunks (3× concurrency) |
| `browser_eval_js` | `eval_js` | `code*`, `tabId` | Yes | **Disabled by default** — requires toggling *Allow arbitrary JS eval* in popup Safety tab |
| `browser_detach_debugger` | `detach_debugger` | `tabId` | Clears it | Detaches specified tab (or all attached tabs via session storage + `chrome.debugger.getTargets()`); works even when paused |

---

## CLI Reference (`agent-kit/bridge-cli.mjs`)

Zero-dependency Node.js 22 CLI client. Supports boolean flags in any position, `--key=value` syntax, and `--` to terminate flags.

### Environment Variables

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `BRIDGE_URL` | Yes | — | Base URL of your Cloudflare Worker (e.g. `https://...workers.dev`) |
| `BRIDGE_TOKEN` | No* | — | Sent as `Authorization: Bearer <BRIDGE_TOKEN>`. *Omit if injected externally by Antigravity **Network Secrets**.* |
| `BRIDGE_ROOM` | No | `"default"` | Target browser room (e.g. `chrome`, `brave`) |

### Commands

```bash
node bridge-cli.mjs status [--no-live]
node bridge-cli.mjs tabs
node bridge-cli.mjs open <url> [--no-wait] [--background]
node bridge-cli.mjs navigate <url> [--tab ID] [--no-wait]
node bridge-cli.mjs activate <tabId>
node bridge-cli.mjs close <tabId>
node bridge-cli.mjs content [--tab ID] [--max-chars N]
node bridge-cli.mjs screenshot [--tab ID] [--full-page] [--format jpeg|png] [--quality 75] [--out shot.jpg]
node bridge-cli.mjs click [--tab ID] [--ref e5 | --selector CSS | --text "Submit" | --x N --y N] [--button left] [--count 1]
node bridge-cli.mjs type <text> [--tab ID] [--ref e3 | --selector CSS] [--clear] [--enter]
node bridge-cli.mjs press <key> [--tab ID]
node bridge-cli.mjs select <value> [--tab ID] [--ref e4 | --selector CSS]
node bridge-cli.mjs scroll [--tab ID] [--direction down|up|top|bottom] [--amount 600] [--ref e9 | --selector CSS]
node bridge-cli.mjs fill-form --json '<fieldsJson>' [--tab ID] [--submit-ref e10 | --submit-selector CSS]
node bridge-cli.mjs wait [--tab ID] [--selector CSS] [--text TEXT] [--url-includes STR] [--timeout 15000]
node bridge-cli.mjs pdf [--tab ID] [--url URL] [--out document.pdf | --no-out]
node bridge-cli.mjs eval <code> [--tab ID]
node bridge-cli.mjs detach [--tab ID]
node bridge-cli.mjs raw <action> '<paramsJson>'
```

---

## Common Workflows

### 1. Inspect a page & click through a form

```bash
node bridge-cli.mjs tabs
node bridge-cli.mjs content --tab 12345
# Review interactive refs from output, then fill & submit:
node bridge-cli.mjs fill-form --tab 12345 \
  --json '[{"ref":"e2","value":"Jane Doe"},{"ref":"e3","type":"select","value":"Indonesia"},{"ref":"e5","type":"checkbox","value":true}]' \
  --submit-ref e8
node bridge-cli.mjs wait --tab 12345 --text "Thank you"
node bridge-cli.mjs screenshot --tab 12345 --out confirmation.jpg
node bridge-cli.mjs detach --tab 12345
```

### 2. Fetch and analyze a PDF behind login / SSO

```bash
# Tab 12345 is showing a PDF (or portal page wrapping an embedded PDF):
node bridge-cli.mjs pdf --tab 12345 --out ./report.pdf
# Then analyze ./report.pdf with Antigravity's view_file, pdftotext, or Python pypdf
```

Via **curl** (if using MCP `browser_fetch_pdf`, which returns `downloadUrl`):

```bash
curl -H "Authorization: Bearer $BRIDGE_TOKEN" "<downloadUrl>" -o report.pdf
curl -X DELETE -H "Authorization: Bearer $BRIDGE_TOKEN" "<downloadUrl>"
```

---

# Security, Privacy & Limits

Because this bridge connects your live browser session (including cookies and authenticated tabs) to a cloud relay and AI agents, review these controls and limits carefully — especially on a company laptop.

---

## Security Controls Built In

### 1. Constant-Time Token Verification & Role Separation
- `timingSafeEqualStr` in `relay/src/hub.ts` hashes both the presented token and the expected secret with **SHA-256** and XORs the 32-byte digests, eliminating both timing and length side-channel leaks.
- Setting an optional `AGENT_TOKEN` separates extension access (`RELAY_TOKEN`) from AI agent access (`AGENT_TOKEN`), so revoking or rotating an agent key never requires reconfiguring your Chrome/Brave extension.
- **No tokens in URLs:** HTTP endpoints accept tokens only via `Authorization: Bearer` or `X-Bridge-Token`. WebSocket connections authenticate via the **first JSON frame** inside an 8-second window rather than `?token=...`.
- **Network Secrets support:** `bridge-cli.mjs` omits the `Authorization` header when `BRIDGE_TOKEN` is unset, letting Antigravity Remote Agents inject credentials at the outbound proxy without exposing the secret inside the VM.

### 2. Strict CORS & Public Surface
- Authenticated routes do **not** emit `Access-Control-Allow-Origin: *`.
- Public routes (`GET /` and `GET /health`) expose no connection state, no browser metadata, no room names, and no token fragments.

### 3. Extension-Side Safety Guardrails
- **Domain & URL Prefix Denylist** (enforced *before* reading, navigating, activating, closing, clicking, typing, screenshotting, polling `wait_for`, or fetching PDFs — AND re-checked *after* HTTP redirects). Default blocked entries:
  - `accounts.google.com`
  - `myaccount.google.com`
  - `chrome://`
  - `brave://`
  - `chrome-extension://`
  - `edge://`
  - `file://`
- **Matching rules (`matchPattern` in `extension/url-guard.js`):**
  - Entries ending with `://` match URL scheme prefixes (e.g., `chrome://`, `file://`).
  - Entries containing `*` act as case-insensitive glob wildcards with repeated `*` collapsed to prevent ReDoS (e.g., `*.bank.*`, `*payroll*`).
  - Full URLs (`https://mail.google.com`, `https://corp.com/admin`) match scheme, host/subdomain, optional port, and path boundary prefix.
  - Host + path entries (`github.com/my-private-org`) match host/subdomain and path boundary prefix.
  - Bare hostnames match exact host and subdomains (e.g., `example.com` blocks `example.com` and `app.example.com`).
  - *Exception:* `chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/` (Chromium's native PDF viewer wrapper) is inspected solely during `screenshot` / `fetch_pdf` to read the underlying real PDF URL, which is then checked against the denylist.
- **Tab redaction on blocked domains:** `list_tabs`, `get_status`, and post-redirect `open_tab`/`navigate` replace the URL and title of denylisted tabs with `"[blocked by denylist]"` so sensitive titles or query tokens do not leak.
- **Strict PDF verification:** `fetch_pdf` re-checks the denylist on `fetched.url` after redirects and strictly requires the `%PDF` magic header before uploading (refusing to upload HTML, JSON, or arbitrary non-PDF local files).
- **Password field redaction:** `pageSnapshot` always masks `<input type="password">` values as `"[redacted]"`.
- **`eval_js` disabled by default:** Arbitrary JavaScript execution requires explicitly checking **Allow arbitrary JS eval** in the popup **Safety** tab.
- **One-click Pause:** Immediately rejects all actions except `get_status` and `detach_debugger` without tearing down the WebSocket.
- **Live Activity Log:** Shows the last 25 commands (action, target, timestamp, duration, error) inside the extension popup.
- **MV3-resilient auto-detach debugger:** `chrome.debugger` tracks attached tabs in `chrome.storage.session` and schedules `chrome.alarms` auto-detach after 2 minutes idle (surviving service worker restarts), or detaches instantly via **Detach**.

### 4. Ephemeral Blob Storage
- PDFs and large screenshots stored in `BridgeHub` SQLite are deleted:
  - Immediately after MCP inlines a large screenshot (`DELETE /internal/blob/:blobId`).
  - Immediately after `bridge-cli.mjs` finishes downloading a PDF or screenshot (awaited with a 4s timeout).
  - Automatically via Durable Object `alarm()` **30 minutes** after upload if left unclaimed.

---

## Company Policy & DLP Considerations

> **Important:** Any page text, screenshot, or PDF requested by an agent travels from your browser → **your Cloudflare Worker** → **the AI agent's VM/model**.

- Do **not** use this bridge on tabs containing secrets, banking credentials, HR/payroll records, or proprietary/internal data forbidden by your employer's acceptable-use or DLP policy.
- Add internal corporate hostnames, SSO portals, password managers, and banking domains to the **Safety → Blocked Domains** list right after installing the extension.
- If IT policy forbids sideloading unpacked extensions (`chrome://policy` disables Developer Mode or sets `ExtensionInstallBlocklist`), **do not** attempt to bypass browser management policies.

---

## Exact Hardcoded & Platform Limits

### Application Limits (in code)

| Limit | Value | Where Defined |
|---|---|---|
| Room name format | 1–64 chars (`a-z`, `A-Z`, `0-9`, `_`, `-`) | `relay/src/index.ts` (`ROOM_RE`) |
| Blob ID format | 8–80 chars (`a-z`, `A-Z`, `0-9`, `_`, `-`) | `relay/src/index.ts` (`BLOB_ID_RE`) |
| WebSocket auth handshake deadline | `8,000 ms` (timer cleared immediately on `auth_ok`) | `relay/src/hub.ts` (`AUTH_TIMEOUT_MS`) |
| Max pending unauth WebSockets / room | `5` | `relay/src/hub.ts` (`MAX_UNAUTH_SOCKETS`) |
| Extension WS keepalive ping / stale watchdog | `20,000 ms` ping / `55,000 ms` stale reconnect | `extension/background.js` |
| Extension reconnect alarm period | `0.5 min` (30 s) | `extension/background.js` |
| Extension reconnect backoff | Exponential `1 s` → max `30 s` | `extension/background.js` |
| Command timeout (`POST /api/command`) | Default `45 s` (clamped `1–120 s`; MCP `fetch_pdf` uses `90 s`) | `relay/src/hub.ts`, `relay/src/index.ts` |
| Upload chunk size (raw binary) | `512 KiB` (`application/octet-stream`, 3 concurrent) | `extension/background.js` (`CHUNK_RAW_BYTES`) |
| Relay max single chunk size | `1 MiB` | `relay/src/hub.ts` (`MAX_CHUNK_BYTES`) |
| Max chunks per blob | `100` | `relay/src/hub.ts` |
| Max blob size (relay) | `30 MiB` | `relay/src/hub.ts` (`MAX_BLOB_BYTES`) |
| Max PDF size (extension default) | `25 MiB` (configurable up to `29 MiB` via `maxBytes`) | `extension/background.js` |
| Max inline base64 blob (`?format=base64`) | `5 MiB` | `relay/src/hub.ts` |
| Inline screenshot threshold | `400,000` base64 chars (~300 KB raw) | `extension/background.js` (`INLINE_SCREENSHOT_LIMIT`) |
| Full-page screenshot max clip | `2560 × 12000` CSS pixels | `extension/cdp.js` |
| Blob TTL in DO SQLite | `30 minutes` | `relay/src/hub.ts` (`BLOB_TTL_MS`) |
| Snapshot max text chars | Default `20,000` (clamped `500–80,000`) | `extension/page-tools.js` |
| Snapshot max headings / links / refs | `40` / `60` / `150` (includes open Shadow DOM) | `extension/page-tools.js` |
| Activity log entries retained | `25` | `extension/background.js` (`MAX_LOG_ENTRIES`) |
| Debugger auto-detach idle alarm | `2 minutes` (toggleable, survives SW restart) | `extension/cdp.js` / `background.js` |

### Cloudflare Workers Free Plan Compatibility

- Uses **SQLite-backed Durable Objects** (`new_sqlite_classes: ["BridgeHub"]`) — available on the **Workers Free plan** with **no credit card required**.
- Uses **no R2**, **no paid queues**, and **no KV** dependencies.
- Free plan daily limits (reset `00:00 UTC`): **100,000 DO requests/day**, **13,000 GB-s DO duration/day**, **5 million SQLite rows read/day**, **100,000 SQLite rows written/day**, **5 GB total SQLite storage** (8 MB max row/BLOB).
- Edge `ping`/`pong` via `setWebSocketAutoResponse` does **not** wake the Durable Object or consume billable duration (~216 requests/day at Cloudflare's 20:1 WS billing ratio).

---

# Troubleshooting & Operations

Quick fixes for the most common issues during deployment, extension pairing, automation, and PDF analysis.

---

## Quick Symptom → Fix Table

| Symptom / Error | Likely Cause | Fix |
|---|---|---|
| `Developer mode` / `Load unpacked` disabled | Company Chrome/Brave policy blocks unpacked extensions | Check `chrome://policy` or `brave://policy`. If IT enforces `ExtensionInstallBlocklist` or disables Developer Mode, you cannot install custom extensions on that profile. |
| Popup badge red `!` (`Auth Error`) / WS close `4001` | Extension token doesn't match `RELAY_TOKEN` on Cloudflare | Verify `RELAY_TOKEN` (not `AGENT_TOKEN` if you set both). Re-run `npx wrangler secret put RELAY_TOKEN` if forgotten, then click **Save & Connect**. |
| `HTTP 401 Unauthorized` from MCP/CLI | Wrong/missing bearer token, or sent `RELAY_TOKEN` when `AGENT_TOKEN` is set | Check header `Authorization: Bearer <TOKEN>`. If `AGENT_TOKEN` is configured on Cloudflare, agents must use `AGENT_TOKEN`. |
| `HTTP 503: Relay secret RELAY_TOKEN is not configured` | Deployed Worker without setting secrets | Run `npx wrangler secret put RELAY_TOKEN` inside `relay/`. |
| `HTTP 503: No browser extension connected to this room` | Extension offline, wrong room name, or laptop asleep | Open popup → confirm badge is green `ON` and Room Name matches `?room=` / `BRIDGE_ROOM`. |
| `HTTP 504: Timed out waiting for browser action` | Heavy page, slow PDF download, or Chrome froze/closed mid-action | Retry with a larger `timeoutMs` (up to `120000` ms) or inspect the extension's **Activity** tab / service worker console. |
| `Automation is currently paused` | Pause toggle is active in popup | Click **Resume** in the extension popup. |
| `Blocked by extension denylist rule "..."` | Target URL matches Safety → Blocked Domains | Expected for `accounts.google.com`, `chrome://`, `brave://`, etc. Edit Safety → Blocked Domains only for domains you intentionally permit. |
| `Element ref "e5" not found or stale` | Page navigated, reloaded, or re-rendered the DOM | Call `browser_get_page_content` again to refresh element refs, then click/type using the new ref. |
| `eval_js is disabled` | Safety toggle is OFF (default) | Enable **Allow arbitrary JS eval** in the popup **Safety** tab if you truly need arbitrary script execution. |
| `Could not fetch PDF ... file://` or `Blocked by extension denylist rule "file://"` | `file://` is blocked by default for safety, or extension lacks local file access | Remove `file://` from popup **Safety → Blocked Domains**, then open `chrome://extensions` (or `brave://extensions`) → **Details** → toggle **Allow access to file URLs** ON. (`fetch_pdf` still enforces `.pdf` + `%PDF` header.) |
| `Fetched resource is not a valid PDF` | Target URL returned HTML/login page/JSON instead of a PDF binary | Confirm the tab is logged in and points to an actual PDF; use `content` (`get_page_content`) for HTML pages. |
| `PDF exceeds maxBytes` / HTTP `413` | PDF larger than 25 MiB default or 30 MiB relay cap | Pass a larger `maxBytes` (up to `30408704` = 29 MiB) for 25–29 MiB PDFs. Files > 30 MiB exceed the DO SQLite limit. |
| `HTTP 404 Blob not found or expired` | Blob was already deleted after reading or exceeded 30-min TTL | Re-run `browser_fetch_pdf` / `node bridge-cli.mjs pdf`. |
| `Cannot access contents of the page` / restricted page | Trying to script `chrome://`, Chrome Web Store, or `brave://` | Chromium forbids extensions from scripting browser-internal pages and the Web Store; navigate to a normal `http(s)://` page first. |
| Yellow *"started debugging this browser"* bar won't go away | `chrome.debugger` still attached after a click/type/full-page screenshot | Click **Detach** in the popup (or call `detach`), or wait 2 minutes for MV3 alarm auto-detach. |

---

## Specific Edge Cases

### 1. PDF Fetching Notes
- **Chrome/Brave native PDF viewer:** Works automatically — the extension extracts the real PDF URL from `tab.url` (or `src=`/`file=` query parameters), re-checks the denylist after HTTP redirects, validates `%PDF` magic bytes, and uploads raw binary chunks.
- **HTML wrapper / portal pages with embedded PDFs:** `fetch_pdf` automatically checks `pageSnapshot().pdfEmbeds` (`<embed>`, `<object>`, `<iframe>`, including open Shadow DOM).
- **Dynamically generated `blob:` PDFs:** Automatically fetched inside the tab's page context via `pageFetchBlobUrl`, verified for `%PDF` magic bytes, and uploaded in 512 KiB raw binary chunks (3× concurrency).
- **Anti-bot / single-use signed URLs:** If the server rejects a second GET for a one-time download URL, save the PDF to disk and upload it directly to your chat (or remove `file://` from the denylist and enable *Allow access to file URLs*).

### 2. React / Vue / Angular Forms Not Updating
- Prefer `browser_type` (which uses CDP `Input.insertText` and real key events) over raw JS assignment.
- `browser_fill_form` and `browser_select_option` use native prototype value setters (`HTMLInputElement.prototype`, `HTMLTextAreaElement.prototype`, `HTMLSelectElement.prototype`) and dispatch bubbling `input` + `change` events so React/Vue controlled state stays in sync.
- For custom autocomplete/combobox widgets (not native `<select>`), use: `browser_click` to open → `browser_type` to filter → `browser_press_key` (`ArrowDown`, `Enter`) or `browser_click` on the option ref.

### 3. `npm install` Warning About `esbuild` / `workerd` Scripts
If a restricted environment prints `npm warn install-scripts ... esbuild / workerd`:
- `npm run typecheck` (`tsc --noEmit`) still passes without those postinstall scripts.
- To run `npx wrangler deploy` or `npx wrangler dev`, run `npm install` on a normal machine/Codespace (or approve `esbuild` and `workerd` scripts in npm config).

### 4. Brave-Specific Notes
- The extension detects Brave via `navigator.brave.isBrave()` and reports `"Brave"` in `browser_status`.
- Brave Shields do **not** block the extension service worker's outbound WebSocket or `fetch` calls to your relay.
- Load via `brave://extensions` → **Developer mode** → **Load unpacked**.

### 5. `wrangler.jsonc` / Durable Object Migration Errors
- Make sure `relay/wrangler.jsonc` keeps `"new_sqlite_classes": ["BridgeHub"]` under `migrations` with `"tag": "v1"`.
- If you ever rename the class, add a **new** migration tag (`v2`) rather than editing `v1` in place.
- Confirm you are on the **Workers Free** plan with SQLite Durable Objects (not legacy KV `new_classes`, which requires a Paid plan).

---

## Live Debugging Commands

### Stream Cloudflare Worker Logs
```bash
cd relay
npx wrangler tail
```

### Inspect the Extension Service Worker Console
1. Open `chrome://extensions` (or `brave://extensions`).
2. Find **Antigravity Browser Bridge**.
3. Click the **service worker** link next to *Inspect views*.
4. Check the **Console** and **Network** tabs for WebSocket reconnects, chunk upload status, or blocked URL messages.

### Quick Relay Health & Auth Verification
```bash
# Public health (no auth needed)
curl https://antigravity-browser-bridge.<your-subdomain>.workers.dev/health

# Authenticated status check (replace room if not "default")
curl -H "Authorization: Bearer YOUR_TOKEN" \
  "https://antigravity-browser-bridge.<your-subdomain>.workers.dev/api/status?room=default"
```
