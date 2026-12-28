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

### 7. Smart Auto-Group & Window-Scoped Tab Group Persistence (`extension/tab-groups.js`)

To keep agent work visually separated from the user's own tabs without hijacking manual organization:

- Every agent-opened or agent-touched ungrouped tab is assigned into a window-scoped tab group (default title `"Antigravity"`, color `"blue"`) using `chrome.tabs.group()` and `chrome.tabGroups.update()`, serialized per `(windowId, title)` via an async lock so concurrent `open_tab` calls never create duplicate groups.
- **Protection rules:** Always skips pinned tabs, `antigravity.google.com`, caller opt-outs (`group: false`), and tabs already belonging to a user-created (non-agent-managed) group.
- **MV3 resilience:** Managed group IDs and `(windowId, title)` mappings persist in `chrome.storage.session` and fall back to `chrome.tabGroups.query({ windowId })` if session state is cold. Optional `groupTitle` / `groupColor` overrides and explicit `group_tabs` / `ungroup_tabs` actions allow per-task sub-groups.

### 8. Shadow DOM Agent Cursor, Focus Box & Opt-In Follow-Agent (`extension/agent-overlay.js`)

Because `cdp.js` dispatches pointer events directly to Blink via `Input.dispatchMouseEvent`, the user's OS hardware cursor remains completely free. To make agent activity easy to follow:

- `overlayShowAction` lazily creates a `pointer-events: none` Shadow DOM host (`#__ag_agent_overlay_host__`, `z-index: 2147483647`) containing an animated branded pointer (default **200 ms** glide), click ripple ring, target bounding-box highlight, subtle viewport glow, and bottom-center action pill.
- `overlaySetHidden(true)` hides the host and awaits two `requestAnimationFrame` frames right before `screenshot` captures (restoring in `finally`), keeping captured images clean.
- `overlayClear()` removes the host cleanly on `detach_debugger`, auto-detach alarms, `close_tab`, or after **8 seconds** of inactivity.
- **Opt-in Follow Agent:** Disabled (`false`) by default so the agent never steals focus away from `antigravity.google.com`; toggled in one click from the extension popup whenever the user wants Brave/Chrome to track the agent's active tab automatically. See [Tab Groups & Visual Agent Cursor](tab-groups-and-agent-cursor.md) for full details.
