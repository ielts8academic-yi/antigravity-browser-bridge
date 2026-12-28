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

- `initialize` — Returns server info (`antigravity-browser-bridge` `1.1.0`), `capabilities: { tools: {} }`, and usage instructions.
- `notifications/initialized` (or any notification without `id`) — Returns HTTP `202` with empty body.
- `ping` — Returns `{}`.
- `tools/list` — Returns all 20 tool schemas from `relay/src/tools.ts`.
- `tools/call` — Dispatches to `BridgeHub`:
  - `browser_status` queries `/internal/status?live=1`, returning DO connection state plus live `paused`, `allowEval`, `autoGroupTabs`, `defaultGroupTitle`, `defaultGroupColor`, `showAgentCursor`, `cursorGlideMs`, `hideOverlayInScreenshots`, `followAgent`, `agentGroups`, and redacted `activeTab`.
  - `browser_screenshot` returns a text metadata block **plus** a native MCP `{ type: "image", data, mimeType }` block (fetching and deleting any temporary blob automatically).
  - `browser_fetch_pdf` enriches the returned JSON with `downloadUrl` (`<origin>/api/blob/:blobId[?room=...]`) and download instructions.
  - Action failures return `{ isError: true, content: [{ type: "text", text: "<error>" }] }`.

---

## All 20 MCP Tools / Extension Actions

| MCP Tool Name | Internal Action | Parameters (`*` = required) | Debugger Banner? | Notes |
|---|---|---|---|---|
| `browser_status` | `get_status` | *(none)* | No | Works even when paused; returns `connected`, `paused`, `allowEval`, `autoGroupTabs`, `showAgentCursor`, `followAgent`, `agentGroups`, browser name, and `activeTab` (redacted if denylisted) |
| `browser_list_tabs` | `list_tabs` | *(none)* | No | Lists all open tabs across windows (including `groupId`) plus `groups` metadata; denylisted tabs have `title` and `url` redacted (`blocked: true`) |
| `browser_open_tab` | `open_tab` | `url*`, `active` (`true`), `waitForLoad` (`true`), `group` (`true`), `groupTitle`, `groupColor` | No | Allows `http://` and `https://` only; auto-groups into `Antigravity` (or `groupTitle`/`groupColor`); checked against denylist before open and redacted if redirected onto a blocked domain |
| `browser_navigate` | `navigate` | `url*`, `tabId`, `waitForLoad` (`true`), `group`, `groupTitle`, `groupColor` | No | Checks both current tab and destination URL against denylist; auto-groups ungrouped work tabs; waits up to 20s and redacts if redirected onto a blocked domain |
| `browser_group_tabs` | `group_tabs` | `tabIds`, `tabId`, `groupId`, `title`, `color`, `collapsed` | No | Groups unpinned, denylist-allowed tabs in the same window into a named/colored group, or renames/recolors/collapses an existing `groupId` |
| `browser_ungroup_tabs` | `ungroup_tabs` | `tabIds`, `tabId`, `agentOnly` (`true`) | No | Removes specified tabs from their groups, or ungroups all tabs inside Antigravity-managed groups when `tabIds` is omitted |
| `browser_activate_tab` | `activate_tab` | `tabId*` | No | Brings allowed tab and its window to front (blocked on denylisted tabs) |
| `browser_close_tab` | `close_tab` | `tabId*` | No | Clears visual overlay and detaches debugger if attached, then closes allowed tab (blocked on denylisted tabs) |
| `browser_get_page_content` | `get_page_content` | `tabId`, `maxTextChars` (`20000`, 500–80000), `includeLinks` (`true`), `includeInteractive` (`true`) | No | Scans document + open Shadow DOM; returns `title`, `url`, `viewport`, `headings` (max 40), `text`, `textTruncated`, `links` (max 60), `interactive` (max 150 with `e1`..`eN` refs, password values redacted), and `pdfEmbeds` |
| `browser_screenshot` | `screenshot` | `tabId`, `fullPage` (`false`), `format` (`"jpeg"` \| `"png"`), `quality` (`75`, 20–95) | Visible active tab: **No**; Full-page / background tab: **Yes** | Temporarily hides visual agent cursor overlay before capture (when enabled); captures beyond viewport up to `2560 × 12000` CSS px; uploads via binary chunks if > 400k base64 chars |
| `browser_click` | `click` | `tabId`, `ref`, `selector`, `text`, `x`, `y`, `button` (`"left"` \| `"right"` \| `"middle"`), `clickCount` (`1`–`3`) | Yes | Scrolls target to center first (supports open Shadow DOM); glides visual Shadow DOM cursor + highlights element box + plays click ripple; dispatches `mouseMoved` + `mousePressed` + `mouseReleased` |
| `browser_type` | `type_text` | `text*`, `tabId`, `ref`, `selector`, `clear` (`false`), `pressEnter` (`false`) | Yes | Glides cursor & highlights target, clicks to focus, optionally sends `Ctrl/Cmd+A` + `Backspace`, types via `Input.insertText` |
| `browser_press_key` | `press_key` | `key*`, `tabId` | Yes | Supports `Enter`, `Tab`, `Escape`/`Esc`, `Backspace`, `Delete`, `Space`, arrows, `Home`, `End`, `PageUp`, `PageDown`, and combos like `Control+a`, `Meta+k`, `Shift+Tab` |
| `browser_select_option` | `select_option` | `value*`, `tabId`, `ref`, `selector` | No | Matches `<select>` by value, exact label (case-insensitive), or substring; highlights target and uses native setter + `input`/`change` events |
| `browser_fill_form` | `fill_form` | `fields*` (`[{ ref, selector, type, value }]`), `tabId`, `submitRef`, `submitSelector` | Only if `submitRef`/`submitSelector` set | Fills text, textarea, contenteditable, select, checkbox, and radio fields in one round-trip, highlights progress, then optionally glides & clicks submit |
| `browser_scroll` | `scroll` | `tabId`, `direction` (`"down"` \| `"up"` \| `"top"` \| `"bottom"`), `amount` (`600`), `ref`, `selector` | No | Returns `{ ok, scrollX, scrollY, innerHeight, scrollHeight, rect? }` |
| `browser_wait_for` | `wait_for` | `tabId`, `selector`, `text`, `urlIncludes`, `timeoutMs` (`15000`, 500–60000) | No | Polls every 400 ms (re-checking denylist on every iteration) until all specified conditions match |
| `browser_fetch_pdf` | `fetch_pdf` | `tabId`, `url`, `maxBytes` (`26214400` = 25 MiB, max 29 MiB) | No | Discovers PDF URL (handles Chrome PDF viewer, embedded PDFs, `blob:` URLs); re-checks denylist after redirects; **strictly requires `%PDF` magic header**; uploads 512 KiB raw binary chunks (3× concurrency) |
| `browser_eval_js` | `eval_js` | `code*`, `tabId` | Yes | **Disabled by default** — requires toggling *Allow arbitrary JS eval* in popup Safety tab |
| `browser_detach_debugger` | `detach_debugger` | `tabId` | Clears it | Detaches specified tab (or all attached tabs via session storage + `chrome.debugger.getTargets()`) **and clears the visual agent cursor overlay**; works even when paused |

*(Internal utility action: `clear_overlay` — callable via `node bridge-cli.mjs clear-overlay [--tab ID]` or `POST /api/command` to remove the visual cursor overlay without detaching the debugger; works even when paused.)*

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
node bridge-cli.mjs open <url> [--no-wait] [--background] [--no-group] [--group-title NAME] [--group-color COLOR]
node bridge-cli.mjs navigate <url> [--tab ID] [--no-wait] [--no-group] [--group-title NAME] [--group-color COLOR]
node bridge-cli.mjs group [--tabs ID1,ID2 | --tab ID] [--group-id ID] [--title NAME] [--color COLOR] [--collapsed | --expanded]
node bridge-cli.mjs ungroup [--tabs ID1,ID2 | --tab ID] [--all]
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
node bridge-cli.mjs clear-overlay [--tab ID]
node bridge-cli.mjs detach [--tab ID]
node bridge-cli.mjs raw <action> '<paramsJson>'
```

---

## Common Workflows

### 1. Open task tabs in a named group, interact with visual cursor, capture clean screenshot & clean up

```bash
node bridge-cli.mjs open "https://en.wikipedia.org/wiki/Main_Page" --group-title "Research" --group-color purple
node bridge-cli.mjs content --tab 12345
# Review interactive refs from output, then fill & submit:
node bridge-cli.mjs fill-form --tab 12345 \
  --json '[{"ref":"e2","value":"Jane Doe"},{"ref":"e3","type":"select","value":"Indonesia"},{"ref":"e5","type":"checkbox","value":true}]' \
  --submit-ref e8
node bridge-cli.mjs wait --tab 12345 --text "Thank you"
node bridge-cli.mjs screenshot --tab 12345 --out confirmation.jpg
node bridge-cli.mjs ungroup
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
