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
- **MV3-resilient auto-detach debugger & overlay cleanup:** `chrome.debugger` tracks attached tabs in `chrome.storage.session` and schedules `chrome.alarms` auto-detach after 2 minutes idle (surviving service worker restarts), clearing both the yellow debugging banner and the Shadow DOM agent cursor overlay.
- **User-controlled UX guardrails (v1.1.0):**
  - Auto-grouping skips `antigravity.google.com`, pinned tabs, and any tab already placed inside a user-created tab group; explicit `group_tabs` / `ungroup_tabs` enforce the URL denylist on every target tab.
  - **Follow Agent** defaults to **OFF** and can only be toggled locally by the user in the extension popup (agents can inspect `followAgent` in `status` but cannot forcibly enable tab-stealing remotely).
  - The visual cursor overlay is rendered inside a `pointer-events: none` Shadow DOM host (zero click interception, auto-hidden during screenshots, auto-removed after 8s idle).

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
| Tab group title max length | `32` chars (default `"Antigravity"`) | `extension/tab-groups.js` |
| Visual cursor glide duration | Default `200 ms` (clamped `0–400 ms`) | `extension/background.js` / `agent-overlay.js` |
| Visual overlay idle auto-fade | `8,000 ms` (clamped `1.5–60 s`) | `extension/agent-overlay.js` |

### Cloudflare Workers Free Plan Compatibility

- Uses **SQLite-backed Durable Objects** (`new_sqlite_classes: ["BridgeHub"]`) — available on the **Workers Free plan** with **no credit card required**.
- Uses **no R2**, **no paid queues**, and **no KV** dependencies.
- Free plan daily limits (reset `00:00 UTC`): **100,000 DO requests/day**, **13,000 GB-s DO duration/day**, **5 million SQLite rows read/day**, **100,000 SQLite rows written/day**, **5 GB total SQLite storage** (8 MB max row/BLOB).
- Edge `ping`/`pong` via `setWebSocketAutoResponse` does **not** wake the Durable Object or consume billable duration (~216 requests/day at Cloudflare's 20:1 WS billing ratio).
