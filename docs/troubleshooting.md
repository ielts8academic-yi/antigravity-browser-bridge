# Troubleshooting & Operations

Quick fixes for the most common issues during deployment, extension pairing, automation, and PDF analysis.

---

## Quick Symptom → Fix Table

| Symptom / Error | Likely Cause | Fix |
|---|---|---|
| `Developer mode` / `Load unpacked` disabled | Company Chrome/Brave policy blocks unpacked extensions | Check `chrome://policy` or `brave://policy`. If IT enforces `ExtensionInstallBlocklist` or disables Developer Mode, you cannot install custom extensions on that profile. |
| Popup badge red `!` (`Auth Error`) / WS close `4001` | Extension token doesn't match `RELAY_TOKEN` on Cloudflare | Verify `RELAY_TOKEN` (not `AGENT_TOKEN` if you set both). Re-run `npx wrangler secret put RELAY_TOKEN` if forgotten, then click **Save & Connect**. |
| `HTTP 401 Unauthorized` from MCP/CLI | Wrong/missing bearer token, or sent `RELAY_TOKEN` when `AGENT_TOKEN` is set | Check header `Authorization: Bearer <TOKEN>`. If `AGENT_TOKEN` is configured on Cloudflare, agents must use `AGENT_TOKEN`. |
| `HTTP 503: Relay secret RELAY_TOKEN is not configured` (or `/health` shows `"configured": false`) | Deployed Worker without secrets, or previous variables were saved as plain `Text` instead of encrypted `Secret` before `keep_vars: true` was enabled | In Cloudflare Dashboard → **Worker → Settings → Variables and Secrets → Add**, set `RELAY_TOKEN` (and `AGENT_TOKEN`) with **Type = Secret** (not plain Text), or run `npx wrangler secret put RELAY_TOKEN`. `relay/wrangler.jsonc` sets `"keep_vars": true` from `v1.1.0` onward. |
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
| Yellow *"started debugging this browser"* bar won't go away | `chrome.debugger` still attached after a click/type/full-page screenshot | Click **Detach** in the popup (or call `detach`), or wait 2 minutes for MV3 alarm auto-detach. Both the debugging banner and visual cursor overlay clear together. |
| `Unknown browser action: group_tabs` or stale behavior after deploy | Brave/Chrome is still running an older unpacked extension build | Extract `antigravity-browser-extension-v1.2.0.zip` over your extension folder and click **Reload (↻)** in `brave://extensions` / `chrome://extensions` (no new permissions since `v1.1.0`). Confirm `status` reports `extensionVersion: "1.2.0"`. |
| `Cannot attach debugger ... another debugger (such as DevTools) is already attached` | Browser DevTools is open on the target tab | Close DevTools on that tab and retry; `v1.2.0` verifies ownership via `Schema.getDomains` instead of silently tracking another debugger. |
| Relay previously showed `connected: true` while commands timed out | Half-open zombie WebSocket after sleep/Wi-Fi drop | Fixed in `v1.2.0`: `GET /api/status?live=1` evicts unresponsive sockets (`4002`, `evictedStaleSocket: true`, `lastSeenAgeMs`), and the extension adds 10 s `CONNECTING`/`auth_ok` timeouts, alarm-backed reconnect, `online` recovery, and a sparse 5-min heartbeat. |
| A specific tab was NOT auto-grouped | By design: pinned tabs, `antigravity.google.com` (including `pendingUrl` and `navigate` destination), and tabs already in your own manual tab groups are skipped | Expected guardrail. Use explicit `node bridge-cli.mjs group --tab <ID> --title "..."` if you intentionally want to move a tab into a group (pinned tabs still cannot be grouped by Chromium). |
| Tab group shows color chip in Brave, but title text appears blank until hovered/clicked | Older Brave tab-strip repaint bug (`brave/brave-browser#52949` on Chromium ~145) | Update Brave to latest Chromium 159+ build; internally the title is set (`tabs` command shows it), and clicking the chip repaints immediately. |
| Visual agent cursor doesn't appear on a PDF tab or `brave://` page | Browser security sandbox prevents scripting Chrome's PDF viewer iframe, Chrome Web Store, and `brave://` / `chrome://` pages | Expected browser limit; automation/PDF fetching still works normally, and the visual cursor renders on standard `http(s)://` pages. |
| Browser keeps switching tabs (or never switches tabs) while agent runs | **Follow Agent** toggle in the extension popup controls tab activation | Open the popup and click the **Follow Agent: OFF / ON** chip (OFF by default so typing in `antigravity.google.com` isn't interrupted; click ON when watching live). |

---

## Specific Edge Cases

### 1. PDF Fetching Notes
- **Chrome/Brave native PDF viewer:** Works automatically — the extension extracts the real PDF URL from `tab.url` (or `src=`/`file=` query parameters), re-checks the denylist after HTTP redirects, validates `%PDF` magic bytes, and uploads raw binary chunks.
- **HTML wrapper / portal pages with embedded PDFs:** `fetch_pdf` automatically checks the lightweight `pageFindPdfEmbeds()` probe (`<embed>`, `<object>`, `<iframe>`, including open Shadow DOM) without running a full page snapshot.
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
