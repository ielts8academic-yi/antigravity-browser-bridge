# Antigravity Browser Bridge (Free Cloudflare Workers Relay)

Connect your local **Chrome** or **Brave** browser to **any Antigravity account** (Web App, Desktop App, CLI, IDE — or any other MCP client) using your own **\$0, no-credit-card Cloudflare Workers + SQLite Durable Object** relay.

Because **you** own the relay URL and secret token, it is **not tied to a single Antigravity account**. Use it across multiple Antigravity accounts, projects, or devices (use different `room` names like `chrome` and `brave` if you want both connected at once).

## Detailed Documentation

- **[Documentation Index](docs/INDEX.md)** — Reading paths and project file layout
- **[Tab Groups & Visual Agent Cursor (v1.1.0)](docs/tab-groups-and-agent-cursor.md)** — Smart Auto-Group, optional task group names, Shadow DOM agent cursor/focus highlight, and opt-in Follow Agent mode
- **[Architecture & Design](docs/architecture.md)** — Sequence diagrams, WebSocket Hibernation, chunked PDF pipeline, and ref mapping
- **[Setup & Deployment](docs/setup-and-deployment.md)** — Cloudflare free deploy, Chrome/Brave setup, multi-room, and connecting multiple Antigravity accounts
- **[API, MCP & Tools Reference](docs/api-and-tools-reference.md)** — HTTP endpoints, WS frames/close codes, all 20 MCP tools, and CLI recipes
- **[Security, Privacy & Limits](docs/security-and-limits.md)** — Token separation, denylist rules, DLP guidance, and exact hardcoded/free-tier limits
- **[Troubleshooting & Operations](docs/troubleshooting.md)** — Symptom-to-fix table, PDF/React quirks, live logs, and upgrades

---

## What's Inside

- `relay/` — Cloudflare Worker + SQLite Durable Object (`BridgeHub`) with:
  - WebSocket Hibernation API + edge `ping`/`pong` auto-response (stays well within the Workers Free plan)
  - Constant-time token verification (`RELAY_TOKEN`, plus optional separate `AGENT_TOKEN`)
  - Chunked PDF/screenshot storage in SQLite (auto-expires after 30 minutes via alarm — no R2 / no credit card needed)
  - Stateless **Streamable HTTP MCP server** at `/mcp` (20 tools) + REST API at `/api/*`
- `extension/` — Zero-build-step Chrome/Brave **Manifest V3** extension (`v1.4.0`, `minimum_chrome_version: "116"`, redundant `activeTab` removed — 6 permissions total):
  - Browse & tab management (`list_tabs`, `open_tab`, `navigate`, `activate_tab`, `close_tab`) with race-free navigation waiters, Follow-Agent-consistent focus defaults (`--active | --background`), and loading-tab safety bounds
  - **Smart Auto-Group (`tab-groups.js`):** Automatically groups agent tabs into a colored `Antigravity` tab group (skipping `antigravity.google.com`, pinned tabs, and your own manual groups), caches live group colors (`ag_group_colors_v1`, `tabGroups.onUpdated`), and supports resilient per-tab fallback ungrouping with immediate cache pruning
  - **Visual Agent Cursor (`agent-overlay.js`):** Two-tier GPU-composited **closed** Shadow DOM pointer (~200 ms glide on active tabs, instant on background tabs, no sync reflow on first draw), dynamic tab-group accent color across all actions, screenshot-synced fade pause/resume, `fetch_pdf` status pill, and 1-click **Follow Agent** toggle (OFF by default)
  - Hardened URL guard (`url-guard.js`): unwraps `blob:` / `view-source:` / `filesystem:`, normalizes trailing DNS dots & default ports, linear-time glob matcher, and `WeakMap` rule cache
  - Page inspection (`page-helpers.js` + `page-tools.js`): shared on-demand isolated-world DOM helper deduplicating Shadow DOM & same-origin `<iframe>` traversal (with live top-level coordinate translation, cross-realm setters, and denylist-filtered `crossOriginFrames` hints), `WeakRef` element refs (`e1`, `e2`, ...), clean invalid CSS selector errors, explicit `maxTextChars: 0` text skip, lightweight PDF embed probe, `MutationObserver`-assisted `wait_for`, visible-only single-pass `--text` resolution, and hardened `fill_form`
  - Real mouse clicks (with CDP `buttons` bitmask), full case-insensitive keyboard typing/shortcuts (`F1`–`F12`, `Shift`, literal `+`), dropdowns, batch form filling, HiDPI `cssContentSize` full-page screenshots, MV3-CSP-safe `eval_js`, and DevTools-aware `detachAll()`
  - Per-tab FIFO command mutex, end-to-end relay cancellation (`{ type: "cancel" }`), 900 KB UTF-8 WebSocket frame guard, evicted-socket filtering, flicker-free WebSocket error transitions, safe badge promises, and bounded background screenshot retries
  - Visible & full-page screenshots (`captureVisibleTab` fast path + bounded CDP full-page; `750 KB` inline threshold)
  - Authenticated PDF fetching (including portals behind SSO/cookies, embedded PDFs, inline `data:application/pdf;base64,...` URIs, chunked `blob:` PDFs with `%PDF` pre-check, O(1) SQLite chunk accounting, smart non-4xx retries, and isolated `--url` fetching)
  - Dirty-safe popup UI with diffed `DocumentFragment` activity log, `withButtonBusy` click locks, Connect/Pause/Detach, Follow Agent & Ungroup quick strip, Relay/Agent/Safety/Activity/Share tabs
- `tests/` — Zero-dependency Node.js 22 unit test suite (`node --test tests/*.test.mjs`) covering standalone `new Function` serialization, MV3 restarts, all `v1.2.0` P0, `v1.3.0` P1 + live E2E, and `v1.4.0` P2/P3 suites.
- `agent-kit/` — Portable multi-account tools:
  - `bridge-cli.mjs` — Zero-dependency Node.js 22 CLI (works with Antigravity **Network Secrets** or env vars)
  - `mcp-stdio.mjs` — Optional zero-dependency stdio MCP wrapper for local CLI/IDE use
  - `mcp_config.example.json` — Ready-to-edit Streamable HTTP MCP config
  - `my-browser-bridge/` — Ready-to-upload **Antigravity Skill** (`SKILL.md` + `scripts/bridge-cli.mjs`)

---

## Step 1: Deploy the Free Cloudflare Worker Relay (~2 minutes)

Requirements: a free Cloudflare account (**no credit card required**).

- **Zero-CLI option (recommended if you can't install CLIs locally):** Push `relay/` to a private GitHub repo, then in the Cloudflare Dashboard go to **Workers & Pages → Create → Workers → Connect to Git**, select the repo (Root directory: `relay`), deploy, and add `RELAY_TOKEN` (and optional `AGENT_TOKEN`) under **Settings → Variables and Secrets**.
- **CLI option (if you have Node.js on any machine/Codespace):**

```bash
cd relay
npm install
npx wrangler login
npx wrangler deploy
openssl rand -hex 24
npx wrangler secret put RELAY_TOKEN
npx wrangler secret put AGENT_TOKEN # optional separate agent token
```

Note your deployed URL: `https://antigravity-browser-bridge.<your-subdomain>.workers.dev`

> **Tip:** Both `relay/` and `wrangler.jsonc` use `new_sqlite_classes` (SQLite-backed Durable Objects) and **never** use R2, keeping everything 100% on Cloudflare's free plan.

---

## Step 2: Load the Extension in Chrome or Brave

1. Open `chrome://extensions` (or `brave://extensions`).
2. Turn on **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select the `extension/` folder.
4. Pin **Antigravity Browser Bridge** to your toolbar and open the popup.
5. In the **Relay** tab, enter:
   - **Relay URL:** `https://antigravity-browser-bridge.<your-subdomain>.workers.dev`
   - **Secret Token:** your `RELAY_TOKEN`
   - **Room Name:** leave `default` (or use `chrome` / `brave` to connect multiple browsers)
6. Click **Save & Connect**. The badge should turn green (**ON** / **Connected**).

> If your company's browser policy disables **Developer mode** or **Load unpacked**, IT blocks custom extensions at the browser level and this cannot be installed on that managed profile.

---

## Step 3: Use It From Antigravity Web App (or Any Account)

### Option A — Antigravity Web App (`antigravity.google.com` Remote Agents)
1. Install the `my-browser-bridge` skill:
   - **Personal skill:** Open **Plugins → Skills → + (Add Skill)** and upload `my-browser-bridge-skill.zip` (or `agent-kit/my-browser-bridge/`).
   - **Or repo skill:** Commit `agent-kit/my-browser-bridge/` to `.agents/skills/my-browser-bridge/` in your attached GitHub repo.
2. Add your relay settings under **Settings → Environments** (or **Project Settings → Environment**):
   - **Environment variable:** `BRIDGE_URL` = `https://antigravity-browser-bridge.<your-subdomain>.workers.dev` (plus optional `BRIDGE_ROOM`)
   - **Network secret (recommended — hidden from the VM):** Add a host-scoped secret for `antigravity-browser-bridge.<your-subdomain>.workers.dev` injecting header `Authorization: Bearer <AGENT_TOKEN_OR_RELAY_TOKEN>`.
   - *(Or set `BRIDGE_TOKEN` as an environment variable if you prefer.)*
3. Ask Antigravity to inspect your open tab, click buttons, fill a form, take a screenshot, or download & analyze a PDF.

### Option B — Remote Streamable HTTP MCP (Local Antigravity App / CLI / IDE only)
Open the extension popup's **Share** tab and copy the **Remote MCP Config** snippet (replacing `YOUR_RELAY_TOKEN` with your `AGENT_TOKEN` or `RELAY_TOKEN`):

```json
{
  "mcpServers": {
    "my-browser": {
      "serverUrl": "https://antigravity-browser-bridge.<your-subdomain>.workers.dev/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_RELAY_TOKEN"
      }
    }
  }
}
```

Add it in local Antigravity App under **Plugins → Installed → MCP Servers → Add MCP Server → + Custom** (or `~/.gemini/config/mcp_config.json` / `.agents/mcp_config.json`).

### Option C — Local stdio MCP (`mcp-stdio.mjs`)
If you run Antigravity CLI/App/IDE locally and prefer stdio:

```json
{
  "mcpServers": {
    "my-browser": {
      "command": "node",
      "args": ["/path/to/agent-kit/mcp-stdio.mjs"],
      "env": {
        "BRIDGE_URL": "https://antigravity-browser-bridge.<your-subdomain>.workers.dev",
        "BRIDGE_TOKEN": "YOUR_RELAY_TOKEN",
        "BRIDGE_ROOM": "default"
      }
    }
  }
}
```

---

## Multi-Browser Rooms (Chrome + Brave at the Same Time)

Set Room Name to `chrome` in Chrome and `brave` in Brave. Then set `BRIDGE_ROOM=brave` in env vars (or append `?room=chrome` / `?room=brave` to `/mcp`).

---

## Safety & Privacy Controls

- **Domain & URL Prefix Denylist** (in the **Safety** tab): Defaults block `accounts.google.com`, `myaccount.google.com`, `chrome://`, `brave://`, `chrome-extension://`, `edge://`, and `file://`. Supports bare domains, full URLs (`https://host/path`), `host/path` prefixes, scheme prefixes, and `*` wildcards. Blocked tabs are redacted in `list_tabs` / `status` and re-checked after HTTP redirects.
- **Strict PDF verification:** `fetch_pdf` verifies `%PDF` magic bytes and re-checks the denylist after redirects, refusing to upload non-PDF pages or arbitrary local files.
- **Pause button:** Instantly blocks all agent actions while keeping the socket alive.
- **Arbitrary JS (`eval_js`):** Disabled by default; enable explicitly in the **Safety** tab only if needed.
- **MV3-resilient debugger auto-detach:** Tracks attached tabs in session storage and uses `chrome.alarms` (2 min idle) so the yellow debugging bar clears reliably even after service worker restarts.
- **Auto-expiring PDFs/blobs:** Uploaded binary chunks are stored temporarily in DO SQLite and automatically purged after **30 minutes** (or deleted immediately after download).
- **Company policy:** Only browse/extract pages and PDFs your organization permits sharing through a cloud relay and cloud AI.
