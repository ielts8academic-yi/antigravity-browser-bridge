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
