# Smart Tab Grouping & Visual Agent Cursor (`v1.1.0`)

This guide documents the two `v1.1.0` user-experience features added to **Antigravity Browser Bridge**:

1. **Smart Auto-Group + Optional Task Group Name** (`extension/tab-groups.js`)
2. **Snappy Shadow DOM Agent Cursor + Element Highlight + Opt-In "Follow Agent"** (`extension/agent-overlay.js`)

Both features run directly inside the zero-build Manifest V3 extension (`extension/`) with lightweight optional tool/CLI extensions in the Cloudflare Worker relay (`relay/src/tools.ts`, `relay/src/hub.ts`) and `agent-kit/bridge-cli.mjs`.

---

## Feature 1 — Smart Auto-Group + Optional Task Group Name

### Design Goals
- Keep your Brave/Chrome tab bar organized automatically whenever an agent opens or acts on tabs.
- Never disturb your personal workflow: **skip `antigravity.google.com`**, **skip pinned tabs**, and **never steal tabs already placed in your own manual tab groups**.
- Survive Manifest V3 service-worker restarts cleanly using `chrome.storage.session` + live window group discovery.
- Support both **zero-effort default grouping** (`Antigravity`, blue) and **task-specific group overrides** (e.g., `Research`, purple) or explicit `group_tabs` / `ungroup_tabs` calls.

### Architecture & Decision Flow

```mermaid
flowchart TD
    A["Agent action on tab<br/>(open_tab, navigate, click, type, fill_form, scroll, content, ...)"] --> B{"autoGroupTabs ON<br/>and group !== false?"}
    B -- No --> SKIP1["Skip grouping"]
    B -- Yes --> C{"tab.pinned or<br/>antigravity.google.com?"}
    C -- Yes --> SKIP2["Skip (protected)"]
    C -- No --> D{"Already in a tab group?"}
    D -- "Yes, NOT managed by Antigravity" --> SKIP3["Preserve user's group"]
    D -- "Yes, already in target group" --> OK0["Reuse existing group"]
    D -- "No (ungrouped) or switching between agent groups" --> E["Acquire per-(windowId, title) lock"]
    E --> F{"Reusable group in same window?<br/>(session cache or tabGroups.query)"}
    F -- Yes --> G["chrome.tabs.group({ tabIds, groupId })"]
    F -- No --> H["chrome.tabs.group({ tabIds, createProperties: { windowId } })<br/>+ chrome.tabGroups.update({ title, color, collapsed: false })"]
    G --> I["Persist groupId + managedGroupIds<br/>to chrome.storage.session"]
    H --> I
```

### Module Implementation (`extension/tab-groups.js`)

| Responsibility | Implementation Detail |
|---|---|
| **Manifest permission** | `"tabGroups"` added to `extension/manifest.json` (`permissions`). |
| **Window-scoped persistence** | Maps `${windowId}::${title.toLowerCase()}` → `groupId` and stores `managedGroupIds` in `chrome.storage.session` (`ag_tab_groups_v1`, `ag_managed_group_ids_v1`). Automatically prunes evicted IDs via `chrome.tabGroups.onRemoved` and on `listTabGroups()`. |
| **Concurrency lock** | `withKeyLock(key, fn)` serializes concurrent `open_tab` calls for the same `(windowId, title)` so parallel tab opens never race to create duplicate `Antigravity` groups. |
| **Service-worker restart recovery** | If `chrome.storage.session` cache is cold, `findReusableGroup` queries `chrome.tabGroups.query({ windowId })` by case-insensitive title match before creating a new group. |
| **Protected hosts & tabs** | `evaluateAutoGroupPolicy` skips pinned tabs (`tab.pinned === true`), `antigravity.google.com` (and subdomains), caller opt-out (`group: false`), and any tab already in a non-agent-managed group (`!managedIds.has(tab.groupId)`). |
| **Valid colors** | `grey`, `blue` (default), `red`, `yellow`, `green`, `pink`, `purple`, `cyan`, `orange`. Invalid colors fall back to the user's default color. |
| **Title normalization** | Whitespace collapsed and capped at **32 characters** (`DEFAULT_GROUP_TITLE = "Antigravity"`). |
| **Non-fatal guarantee** | Auto-grouping in `ensureTabGrouped` never throws — if a browser does not implement `chrome.tabGroups` or a tab closes mid-flight, the primary browser action still succeeds and reports `{ grouped: false, reason }`. |

### Explicit Tab Group Actions & CLI Commands

| Action / MCP Tool | CLI Command | Behavior |
|---|---|---|
| `open_tab` / `browser_open_tab` | `node bridge-cli.mjs open <url> [--group-title "Research"] [--group-color purple] [--no-group]` | Opens the tab and auto-groups it immediately (before waiting for load). Returns `group: { grouped, created, groupId, title, color }`. |
| `navigate` / `browser_navigate` | `node bridge-cli.mjs navigate <url> --tab <ID> [--group-title "Docs"] [--group-color cyan]` | Navigates and auto-groups (unless protected or `--no-group`). |
| `list_tabs` / `browser_list_tabs` | `node bridge-cli.mjs tabs` | Includes `groupId` (`number \| null`) on each tab plus a top-level `groups: [{ id, windowId, title, color, collapsed, managedByAgent }]` array. |
| `group_tabs` / `browser_group_tabs` | `node bridge-cli.mjs group --tabs <ID1>,<ID2> --title "Research" --color purple [--collapsed \| --expanded]` | Groups specific unpinned tabs (same window, denylist-checked) or updates an existing `--group-id`. |
| `ungroup_tabs` / `browser_ungroup_tabs` | `node bridge-cli.mjs ungroup [--tabs <ID1>,<ID2>] [--all]` | Ungroups specified tabs, or (when omitted) ungroups all tabs in **Antigravity-managed** groups only (`--all` also ungroups non-agent groups). |
| Popup 1-click button | **Ungroup Tabs** (in quick strip) | Instantly ungroups all Antigravity-managed tabs in one click. |

### Known Platform Constraints (Acceptable Tradeoffs)
- **Pinned tabs:** Chromium forbids adding pinned tabs to tab groups; they are cleanly skipped.
- **Window boundary:** Chromium tab groups cannot span multiple browser windows; each window gets its own `Antigravity` group automatically.
- **Brave tab-strip title repaint:** Older Brave builds (Chromium ~145, `brave/brave-browser#52949`) showed group colors immediately but occasionally delayed repainting the title chip on programmatic updates. Brave Chromium 159+ should render both cleanly; verify visually after reloading `v1.1.0`.

---

## Feature 2 — Snappy Shadow DOM Agent Cursor + Element Highlight + Opt-In "Follow Agent"

### Why Your Physical Mouse Stays Free
`extension/cdp.js` (`clickAt`, `insertText`, `pressKey`) dispatches trusted input via Chrome DevTools Protocol (`Input.dispatchMouseEvent`), which targets the tab's renderer directly without moving your Windows/macOS OS cursor. Feature 2 adds a clean, zero-interference visual layer inside web pages so you can see exactly where the agent is pointing and focusing.

### Architecture & Visual Components (`extension/agent-overlay.js`)

All overlay functions (`overlayShowAction`, `overlaySetHidden`, `overlayClear`) are standalone functions injected on demand via `chrome.scripting.executeScript` — requiring **no persistent content scripts** and **no extra manifest permissions**.

```mermaid
sequenceDiagram
    participant A as Agent (CLI / MCP)
    participant B as Extension (background.js)
    participant O as Page Shadow DOM (agent-overlay.js)
    participant C as CDP (cdp.js)

    A->>B: click { tabId, ref: "e5" }
    B->>B: maybeFollowTab (only if Follow Agent = ON)
    B->>B: maybeAutoGroupTab (default: ON)
    B->>O: pageResolveTarget -> { x, y, rect, text }
    B->>O: overlayShowAction({ kind: "move", x, y, rect, glideMs: 200 })
    Note over O: Pointer glides smoothly (200ms)<br/>Focus box wraps target rect<br/>Bottom pill: Clicking "..."
    B->>B: await sleep(glideMs)
    B->>O: overlayShowAction({ kind: "click", x, y, glideMs: 0 })
    Note over O: Click ripple ring + press scale
    B->>C: Input.dispatchMouseEvent (mouseMoved -> mousePressed -> mouseReleased)
    Note over O: pointer-events: none -> real click hits page cleanly
    A->>B: screenshot { tabId }
    B->>O: overlaySetHidden(true) + 2x requestAnimationFrame
    B->>C: captureVisibleTab / Page.captureScreenshot
    B->>O: overlaySetHidden(false)
    A->>B: detach_debugger { tabId }
    B->>C: chrome.debugger.detach
    B->>O: overlayClear()
```

### Visual Elements Inside Shadow DOM (`#__ag_agent_overlay_host__`)
1. **Isolated Host (`pointer-events: none`, `z-index: 2147483647`):** Uses an open Shadow DOM with `:host { all: initial; }` so page CSS never leaks in and overlay CSS never leaks out. Every CDP click passes straight through to the underlying webpage element.
2. **Animated Agent Cursor (`.ag-cursor`):** Custom crisp SVG pointer with a compact `"Antigravity"` badge colored to match your active tab group color. Tracks its last `(x, y)` on `window.__agAgentOverlayState` and smoothly glides using `transform: translate3d(...)` (`cubic-bezier(0.22, 1, 0.36, 1)`), default **200 ms** (configurable `0–400 ms` in popup **Agent** tab).
3. **Click Ripple & Press Feedback (`.ag-ripple`):** Expanding ring at `(x, y)` right as CDP clicks — blue/accent for left-click, amber double-ring for double-click, purple for right-click.
4. **Element Focus Highlight Box (`.ag-focus`):** Rounded highlight box wrapped around the exact element `rect` returned by `pageResolveTarget`, `pageSelectOption`, `pageFillForm`, and targeted `pageScroll`.
5. **Subtle Viewport Glow + Bottom Status Pill (`.ag-frame`, `.ag-pill`):** Thin colored viewport inset border and a dark translucent status pill anchored at **bottom-center** (so it never collides with Chrome/Brave's top yellow debugging banner).
6. **Reduced Motion Support:** Automatically disables slide/ripple animations when `@media (prefers-reduced-motion: reduce)` is enabled in the OS.
7. **Auto-Clean Lifecycle:**
   - **During screenshots:** If *Hide overlay in screenshots* is ON (default), `overlaySetHidden(true)` hides the host and awaits two `requestAnimationFrame` frames before capture, then restores it in a `finally` block.
   - **On idle:** Automatically fades out and removes the host node after **8 seconds** of inactivity.
   - **On `detach_debugger` / auto-detach alarm / `close_tab` / popup Detach or Clear Cursor:** Immediately removes the overlay host and timers.

### Opt-In "Follow Agent" Mode
- **Default: `OFF`** — so while you are typing in `antigravity.google.com` or working in another tab, the agent works cleanly inside its tab group without stealing window focus.
- **1-Click Toggle:** Click **`Follow Agent: OFF`** right beneath the top Connect/Pause/Detach row in the extension popup to switch it to **`Follow Agent: ON`**. When ON, active browsing commands (`open_tab`, `navigate`, `get_page_content`, `click`, `type_text`, `press_key`, `select_option`, `fill_form`, `scroll`, `wait_for`) automatically activate the target tab so you can watch the agent work live across tabs.
- **User-only control:** Remote agents can *read* `followAgent` in `status`, but cannot forcibly toggle it ON remotely.

### Known Platform Constraints (Acceptable Tradeoffs)
- **Browser chrome & restricted pages:** Extensions cannot inject DOM overlays into the address bar, tab strip, `brave://`, `chrome://`, Chrome Web Store, or inside Chromium's sandboxed PDF viewer iframe. On those pages, overlay injection silently no-ops while automation continues unaffected.
- **Glide timing:** A `200 ms` glide adds ~0.2 s per click/focus action. Set **Cursor Glide Speed** to `0 ms` (instant) or disable **Visual agent cursor** in the **Agent** tab whenever you want maximum batch speed.

---

## Settings Reference (Extension Popup → `Agent` Tab + Quick Strip)

| Setting Key (`chrome.storage.local`) | UI Control | Default | Description |
|---|---|---|---|
| `followAgent` | Quick strip chip (`Follow Agent: OFF/ON`) | `false` | Auto-activates the tab the agent is currently working on. |
| `autoGroupTabs` | Agent tab toggle | `true` | Auto-groups agent-opened and ungrouped tabs the agent works on. |
| `defaultGroupTitle` | Agent tab text input | `"Antigravity"` | Default tab group label (max 32 chars). |
| `defaultGroupColor` | Agent tab color select | `"blue"` | Default tab group color (also drives visual cursor accent color). |
| `showAgentCursor` | Agent tab toggle | `true` | Enables the Shadow DOM cursor, focus box, click ripple, and status pill. |
| `hideOverlayInScreenshots` | Agent tab toggle | `true` | Temporarily hides the overlay during `screenshot` captures. |
| `cursorGlideMs` | Agent tab slider (`0–400 ms`) | `200` | Smooth pointer transition duration before clicking/focusing. |

Live telemetry reported by `node bridge-cli.mjs status` (and `GET /api/status?live=1`):
- `extensionVersion`: `"1.1.0"`
- `autoGroupTabs`, `defaultGroupTitle`, `defaultGroupColor`
- `showAgentCursor`, `cursorGlideMs`, `hideOverlayInScreenshots`
- `followAgent`
- `agentGroups`: array of active Antigravity-managed tab groups (`[{ id, windowId, title, color, collapsed, managedByAgent }]`)

---

## Upgrading From `v1.0.0` to `v1.1.0` in Brave / Chrome

Because `v1.1.0` adds the `"tabGroups"` permission in `extension/manifest.json` and two new ES modules (`tab-groups.js`, `agent-overlay.js`):

1. **Replace your unpacked extension folder** with the updated `extension/` files from `antigravity-browser-extension-v1.1.0.zip` (extract directly over your existing permanent extension folder so Chrome/Brave keeps the **same extension ID and saved `chrome.storage.local` settings** — your Relay URL, `RELAY_TOKEN`, Room, and Blocked Domains stay intact!).
2. Open `brave://extensions` (or `chrome://extensions`).
3. Click the **Reload (↻)** button on **Antigravity Browser Bridge**.
   - Verify the version updates to **`1.1.0`** and the badge returns to green **`ON`**.
4. Click the extension toolbar icon and confirm:
   - The **`Follow Agent: OFF`** chip and **`Ungroup Tabs`** button appear below Connect/Pause/Detach.
   - The new **`Agent`** tab appears between **Relay** and **Safety**.
5. Run a live verification in Antigravity:
   - `node <cli> status` → confirm `extensionVersion: "1.1.0"`, `autoGroupTabs: true`, `showAgentCursor: true`, `followAgent: false`.
   - Open a test tab (e.g. `https://en.wikipedia.org/wiki/Main_Page`), verify it lands in the blue **`Antigravity`** tab group, perform a `type` + `click` (watch the animated cursor glide + focus box + click ripple), capture a `screenshot` (confirm the overlay is cleanly hidden in the image), test `--group-title "Research" --group-color purple`, then run `ungroup` and `detach`.
