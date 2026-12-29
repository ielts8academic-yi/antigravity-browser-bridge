---
name: my-browser-bridge
description: Control the user's live Chrome or Brave browser via their self-hosted Cloudflare Workers relay. Use when asked to inspect open tabs, browse using their logged-in browser, organize agent tabs into tab groups, capture screenshots, click/type/fill forms with visual cursor feedback, or download and analyze PDFs open in their browser.
---

# My Browser Bridge (Live Chrome / Brave Relay — v1.3.0)

You can control the user's live, logged-in **Chrome** or **Brave** browser through their personal Cloudflare Workers relay (`antigravity-browser-bridge`).

## Mode A: Antigravity Web App / Remote Agents (CLI Helper — Primary)

On **Antigravity Web App (`antigravity.google.com`)**, run the bundled zero-dependency Node script `scripts/bridge-cli.mjs`:

1. **Locate `bridge-cli.mjs`:**
   - Look at the `[Skill directory: <dir>]` line at the top of this skill output and run `node <dir>/scripts/bridge-cli.mjs ...`
   - If the skill is committed in the project repo, it lives at `<repo>/.agents/skills/my-browser-bridge/scripts/bridge-cli.mjs`.
   - If neither path is on disk (e.g., skill resource fetched remotely), call `get_skill_resources` for `["scripts/bridge-cli.mjs"]` and save it to your scratch directory before running.

2. **Verify configuration:**
   - Requires `BRIDGE_URL` in environment variables (e.g., `https://antigravity-browser-bridge.<subdomain>.workers.dev`). Optional: `BRIDGE_ROOM` (default `"default"`).
   - Authentication: prefer a host-scoped **Network Secret** for your Worker hostname injecting `Authorization: Bearer <AGENT_TOKEN>` (then `BRIDGE_TOKEN` stays unset inside the VM). Alternatively, `BRIDGE_TOKEN` can be set as an environment variable.
   - If `BRIDGE_URL` is missing, do **not** ask the user to paste tokens in chat—guide them to set `BRIDGE_URL` (Environment Variable) and the Bearer token (Network Secret) in **Settings → Environments** or **Project Settings → Environment**.

3. **Standard workflow:**

```bash
CLI="<skill-dir>/scripts/bridge-cli.mjs"

node "$CLI" status
node "$CLI" tabs
node "$CLI" open "https://example.com" --group-title "Research" --group-color purple
node "$CLI" open "https://example.com" --active   # explicitly bring tab to front
node "$CLI" content --tab <ID>
node "$CLI" click --tab <ID> --ref e5
node "$CLI" type "hello world" --tab <ID> --ref e3 --clear --enter
node "$CLI" fill-form --tab <ID> --json '[{"ref":"e2","value":"Jane"}]' --submit-ref e8
node "$CLI" wait --tab <ID> --text "Saved"
node "$CLI" screenshot --tab <ID> --out shot.jpg
node "$CLI" screenshot --tab <ID> --full-page --out full.jpg
node "$CLI" pdf --tab <ID> --out document.pdf
node "$CLI" pdf --url "https://example.com/file.pdf" --out document.pdf
node "$CLI" group --tabs <ID1>,<ID2> --title "Research" --color purple
node "$CLI" ungroup
node "$CLI" detach --tab <ID>
```

- **Focus & Follow Agent (v1.3.0):** `open` omits `active` by default so the extension honors the user's **Follow Agent** toggle (opens in the background when **Follow Agent: OFF**, foreground when **ON**). Pass `--active` only when the user asks to bring a tab to the front, or `--background` to force background opening.
- **Smart Auto-Group:** Tabs you open or act on are automatically grouped into the user's colored `Antigravity` tab group (skipping `antigravity.google.com`, pinned tabs, and the user's own manual groups). Standalone `pdf --url` (without `--tab`) does not touch or group the user's active tab. Pass `--group-title "<Task>" --group-color <color>` on `open` / `navigate` when a workflow deserves its own group, or `--no-group` to opt out for one tab. Use `group` / `ungroup` for explicit control.
- **Visual Agent Cursor:** Interactive actions automatically show a smooth Shadow DOM pointer, click ripple, focus highlight box, and status pill in-page, and automatically hide the overlay during `screenshot`. Do not try to work around the user's **Follow Agent** toggle—respect their browser preference.
- Always call `content` before clicking/typing so element refs (`e1`, `e2`, ...) are fresh; re-run `content` after navigation or major DOM changes.
- After saving a screenshot or PDF locally, inspect it with `view_file` (or extract PDF text with `pdftotext` / Python `pypdf`).
- Call `detach` after clicking, typing, or full-page screenshots so both Chrome/Brave's yellow debugging banner and the visual cursor overlay clear immediately.

## Mode B: Local Antigravity App / CLI / IDE (Optional MCP Tools)

If you are running locally (not Remote Agents on the web) and the `my-browser` Streamable HTTP MCP server is attached, call the MCP tools directly (`browser_status`, `browser_list_tabs`, `browser_open_tab`, `browser_group_tabs`, `browser_ungroup_tabs`, `browser_get_page_content`, `browser_click`, `browser_type`, `browser_fill_form`, `browser_screenshot`, `browser_fetch_pdf`, `browser_detach_debugger`).

## Safety Rules

- Never ask the user to paste secret tokens in chat; direct them to Network Secrets or Environment settings.
- Respect the extension's **Blocked Domains** denylist and **Pause** toggle—if an action or tab is blocked or paused, stop and ask the user.
- Call `detach` after multi-step automation so both the debugging bar and visual overlay are dismissed cleanly.
