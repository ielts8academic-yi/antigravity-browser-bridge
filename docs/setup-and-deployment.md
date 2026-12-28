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
   - Add **`RELAY_TOKEN`** with **Type = Secret** *(encrypted — never plain Text, which Wrangler treats as non-secret)* and paste a strong random 48-char hex string.
   - *(Recommended)* Add **`AGENT_TOKEN`** with **Type = Secret** (different random string) so you can rotate or revoke agent access without reconfiguring Chrome/Brave.
   - *(Safety belt: `relay/wrangler.jsonc` also sets `"keep_vars": true` so future Git deploys preserve Dashboard variables.)*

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

#### Popup Tabs & Quick Strip Overview

- **Quick Strip (below Connect / Pause / Detach):**
  - **Follow Agent: OFF / ON:** 1-click toggle (OFF by default) — when ON, automatically activates whichever tab the agent is currently working on.
  - **Ungroup Tabs:** 1-click cleanup that ungroups all tabs inside Antigravity-managed tab groups.
- **Relay:** URL, token, room, Save & Connect, Test.
- **Agent:** Auto-group toggle (ON by default), Default Group Name (`Antigravity`) & Color (`Blue`), Visual Agent Cursor toggle (ON by default), Hide overlay in screenshots toggle (ON by default), Cursor Glide Speed slider (`0–400 ms`, default `200 ms`), and **Clear Cursor** button.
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
