import * as cdp from "./cdp.js";
import {
  DEFAULT_DENYLIST,
  CHROME_PDF_VIEWER_PREFIX,
  findBlockingRule,
  isUrlBlocked,
} from "./url-guard.js";
import {
  pageSnapshot,
  pageResolveTarget,
  pageSelectOption,
  pageFillForm,
  pageScroll,
  pageCheckWait,
  pageFetchBlobUrl,
} from "./page-tools.js";

const DEFAULT_SETTINGS = {
  relayUrl: "",
  token: "",
  room: "default",
  enabled: false,
  paused: false,
  allowEval: false,
  autoDetachMinutes: 2,
  denylist: DEFAULT_DENYLIST,
  log: [],
};

const MAX_LOG_ENTRIES = 25;
const CHUNK_RAW_BYTES = 512 * 1024; // 512 KiB raw binary per HTTP chunk
const CHUNK_CONCURRENCY = 3;
const INLINE_SCREENSHOT_LIMIT = 400_000; // base64 chars before chunked blob upload
const PING_INTERVAL_MS = 20_000;
const PONG_STALE_MS = 55_000;

let settings = { ...DEFAULT_SETTINGS };
let ws = null;
let status = "disconnected"; // disconnected | connecting | connected | auth_error | paused | error
let lastError = "";
let pingTimer = null;
let reconnectTimer = null;
let reconnectAttempt = 0;
let intentionalClose = false;
let lastPongAt = 0;
let initPromise = null;

async function loadSettings() {
  const stored = await chrome.storage.local.get(Object.keys(DEFAULT_SETTINGS));
  settings = { ...DEFAULT_SETTINGS, ...stored };
  if (!Array.isArray(settings.denylist)) settings.denylist = [...DEFAULT_DENYLIST];
  if (!Array.isArray(settings.log)) settings.log = [];
  cdp.setAutoDetachMinutes(settings.autoDetachMinutes);
}

async function saveSettings(patch) {
  settings = { ...settings, ...patch };
  await chrome.storage.local.set(patch);
  if ("autoDetachMinutes" in patch) {
    cdp.setAutoDetachMinutes(settings.autoDetachMinutes);
  }
}

function normalizeRelayUrl(raw) {
  return String(raw || "")
    .trim()
    .replace(/\/+$/, "");
}

function toWsUrl(relayUrl, room) {
  const clean = normalizeRelayUrl(relayUrl);
  const wsBase = clean.replace(/^https:\/\//i, "wss://").replace(/^http:\/\//i, "ws://");
  return `${wsBase}/ws?room=${encodeURIComponent(room || "default")}`;
}

function setStatus(nextStatus, errText = "") {
  status = nextStatus;
  lastError = errText;
  updateBadge();
  broadcastState();
}

function updateBadge() {
  const map = {
    connected: { text: "ON", color: "#238636" },
    connecting: { text: "...", color: "#9e6a03" },
    paused: { text: "||", color: "#d29922" },
    auth_error: { text: "!", color: "#da3633" },
    error: { text: "!", color: "#da3633" },
    disconnected: { text: "", color: "#6e7681" },
  };
  const cfg = map[status] || map.disconnected;
  chrome.action.setBadgeText({ text: settings.paused && status === "connected" ? "||" : cfg.text });
  chrome.action.setBadgeBackgroundColor({
    color: settings.paused && status === "connected" ? "#d29922" : cfg.color,
  });
}

function broadcastState() {
  chrome.runtime
    .sendMessage({
      type: "state_update",
      state: getPublicState(),
    })
    .catch(() => {
      // popup not open
    });
}

function getPublicState() {
  return {
    status: settings.enabled && settings.paused && status === "connected" ? "paused" : status,
    rawStatus: status,
    lastError,
    settings: {
      ...settings,
    },
  };
}

async function appendLog(entry) {
  const item = {
    ts: Date.now(),
    action: entry.action,
    target: String(entry.target || "").slice(0, 120),
    ok: Boolean(entry.ok),
    ms: entry.ms,
    error: entry.error ? String(entry.error).slice(0, 160) : undefined,
  };
  const nextLog = [item, ...(settings.log || [])].slice(0, MAX_LOG_ENTRIES);
  await saveSettings({ log: nextLog });
  broadcastState();
}

async function detectBrowserName() {
  try {
    if (navigator.brave && (await navigator.brave.isBrave())) {
      return "Brave";
    }
  } catch {
    // ignore
  }
  const ua = navigator.userAgent || "";
  if (ua.includes("Edg/")) return "Edge";
  if (ua.includes("Chrome/")) return "Chrome";
  return "Chromium";
}

function stopTimers() {
  if (pingTimer) {
    clearInterval(pingTimer);
    pingTimer = null;
  }
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function disconnect(reason = "") {
  intentionalClose = true;
  stopTimers();
  lastPongAt = 0;
  if (ws) {
    try {
      ws.close(1000, "User disconnect");
    } catch {
      // ignore
    }
    ws = null;
  }
  setStatus("disconnected", reason);
}

function forceReconnect(reason = "Connection stalled — reconnecting...") {
  stopTimers();
  const dead = ws;
  ws = null;
  lastPongAt = 0;
  if (dead) {
    try {
      dead.close(4002, "Keepalive timeout");
    } catch {
      // ignore
    }
  }
  if (!intentionalClose && settings.enabled) {
    setStatus("disconnected", reason);
    scheduleReconnect();
  }
}

function scheduleReconnect() {
  if (!settings.enabled || intentionalClose) return;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  const delay = Math.min(1000 * Math.pow(2, reconnectAttempt), 30000);
  reconnectAttempt++;
  reconnectTimer = setTimeout(() => {
    connect().catch(() => {});
  }, delay);
}

async function connect() {
  await ensureInit();
  const relayUrl = normalizeRelayUrl(settings.relayUrl);
  if (!relayUrl || !settings.token) {
    setStatus("error", "Enter your Relay URL and Secret Token first.");
    return;
  }
  if (!/^https?:\/\//i.test(relayUrl)) {
    setStatus("error", "Relay URL must start with https:// (or http:// for localhost).");
    return;
  }

  intentionalClose = false;
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    return;
  }

  stopTimers();
  setStatus("connecting");

  let socket;
  try {
    socket = new WebSocket(toWsUrl(relayUrl, settings.room));
  } catch (err) {
    setStatus("error", String(err?.message || err));
    scheduleReconnect();
    return;
  }

  ws = socket;
  lastPongAt = Date.now();

  socket.addEventListener("open", async () => {
    if (ws !== socket) return;
    lastPongAt = Date.now();
    const browser = await detectBrowserName();
    const manifest = chrome.runtime.getManifest();
    socket.send(
      JSON.stringify({
        type: "auth",
        token: settings.token,
        browserInfo: {
          browser,
          extensionVersion: manifest.version,
          userAgent: navigator.userAgent,
          platform: navigator.platform || "",
        },
      })
    );

    // Send lightweight keepalive every 20s (answered at Cloudflare edge without waking DO)
    // and detect half-open zombie connections after sleep or network changes.
    pingTimer = setInterval(() => {
      if (ws !== socket) {
        stopTimers();
        return;
      }
      if (socket.readyState !== WebSocket.OPEN) return;
      if (Date.now() - lastPongAt > PONG_STALE_MS) {
        forceReconnect("Keepalive timeout — reconnecting...");
        return;
      }
      try {
        socket.send("ping");
      } catch {
        forceReconnect("WebSocket send failed — reconnecting...");
      }
    }, PING_INTERVAL_MS);
  });

  socket.addEventListener("message", async (event) => {
    if (ws !== socket) return;
    lastPongAt = Date.now();
    if (event.data === "pong") return;

    let msg;
    try {
      msg = JSON.parse(String(event.data));
    } catch {
      return;
    }

    if (msg.type === "auth_ok") {
      reconnectAttempt = 0;
      setStatus("connected");
      return;
    }

    if (msg.type === "auth_error") {
      intentionalClose = true;
      stopTimers();
      setStatus("auth_error", msg.error || "Invalid secret token.");
      return;
    }

    if (msg.type === "cmd" && typeof msg.id === "string") {
      const started = Date.now();
      let response;
      try {
        const data = await dispatchAction(msg.action, msg.params || {});
        response = { type: "res", id: msg.id, ok: true, data };
        appendLog({
          action: msg.action,
          target: summarizeTarget(msg.params || {}, data),
          ok: true,
          ms: Date.now() - started,
        }).catch(() => {});
      } catch (err) {
        const errMsg = String(err?.message || err);
        response = { type: "res", id: msg.id, ok: false, error: errMsg };
        appendLog({
          action: msg.action,
          target: summarizeTarget(msg.params || {}),
          ok: false,
          ms: Date.now() - started,
          error: errMsg,
        }).catch(() => {});
      }

      if (ws === socket && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify(response));
      }
    }
  });

  socket.addEventListener("close", (event) => {
    if (ws !== socket) return;
    ws = null;
    stopTimers();
    lastPongAt = 0;
    if (event.code === 4001) {
      intentionalClose = true;
      setStatus("auth_error", event.reason || "Authentication failed. Check your RELAY_TOKEN.");
      return;
    }
    if (!intentionalClose && settings.enabled) {
      setStatus("disconnected", event.reason || "Connection lost — reconnecting...");
      scheduleReconnect();
    } else {
      setStatus("disconnected");
    }
  });

  socket.addEventListener("error", () => {
    if (ws !== socket) return;
    if (status !== "auth_error") {
      setStatus("error", "WebSocket connection failed. Check Relay URL.");
    }
  });
}

function summarizeTarget(params, data) {
  if (params.url) return params.url;
  if (params.ref) return `ref:${params.ref}`;
  if (params.selector) return params.selector;
  if (params.key) return `key:${params.key}`;
  if (data?.url) return data.url;
  if (params.tabId) return `tab:${params.tabId}`;
  return "";
}

// --- Safety / Denylist helpers ---

function assertUrlAllowed(url, options = {}) {
  const blockedBy = findBlockingRule(url, settings.denylist, options);
  if (blockedBy) {
    throw new Error(`Blocked by extension denylist rule "${blockedBy}" for URL: ${url}`);
  }
}

function isTabBlocked(url) {
  return isUrlBlocked(url, settings.denylist);
}

function hasPdfMagicBytes(bytes) {
  return (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x25 && // %
    bytes[1] === 0x50 && // P
    bytes[2] === 0x44 && // D
    bytes[3] === 0x46    // F
  );
}

async function resolveTab(tabId) {
  if (typeof tabId === "number") {
    return chrome.tabs.get(tabId);
  }
  const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (active) return active;
  const [anyActive] = await chrome.tabs.query({ active: true });
  if (anyActive) return anyActive;
  throw new Error("No active browser tab found.");
}

async function waitForTabComplete(tabId, timeoutMs = 20000) {
  const tab = await chrome.tabs.get(tabId);
  if (tab.status === "complete") return tab;

  return new Promise((resolve) => {
    let done = false;
    const finish = async () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      resolve(await chrome.tabs.get(tabId).catch(() => tab));
    };
    const onUpdated = (updatedId, info) => {
      if (updatedId === tabId && info.status === "complete") {
        finish();
      }
    };
    const timer = setTimeout(finish, timeoutMs);
    chrome.tabs.onUpdated.addListener(onUpdated);
  });
}

async function execInTab(tabId, func, args = []) {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    func,
    args,
  });
  if (!results || results.length === 0) {
    throw new Error("Script execution returned no result (page may be restricted).");
  }
  return results[0].result;
}

// --- Binary / Blob chunk upload helpers ---

function base64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function guessFilename(url, contentType) {
  try {
    const u = new URL(url);
    const seg = u.pathname.split("/").filter(Boolean).pop() || "document.pdf";
    const clean = decodeURIComponent(seg).replace(/[^\w.\-() ]+/g, "_").replace(/^[.\s]+/, "");
    const base = clean || "document.pdf";
    if (contentType.includes("pdf") && !base.toLowerCase().endsWith(".pdf")) {
      return `${base}.pdf`;
    }
    return base;
  } catch {
    return contentType.includes("pdf") ? "document.pdf" : "file.bin";
  }
}

async function uploadSingleChunk(relayUrl, room, blobId, index, totalChunks, slice, mimeType, filename) {
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(`${relayUrl}/api/blob/${blobId}/chunk?room=${room}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          Authorization: `Bearer ${settings.token}`,
          "X-Chunk-Index": String(index),
          "X-Chunk-Total": String(totalChunks),
          "X-Blob-Mime": mimeType,
          "X-Blob-Filename": encodeURIComponent(filename),
        },
        body: slice,
      });
      if (!res.ok) {
        throw new Error(`Chunk ${index + 1}/${totalChunks} failed: HTTP ${res.status}`);
      }
      return;
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
    }
  }
  throw lastErr;
}

async function uploadBlobBytes(bytes, mimeType, filename) {
  const relayUrl = normalizeRelayUrl(settings.relayUrl);
  const room = encodeURIComponent(settings.room || "default");
  const blobId = crypto.randomUUID().replace(/-/g, "");
  const totalChunks = Math.max(1, Math.ceil(bytes.byteLength / CHUNK_RAW_BYTES));

  // Upload chunk 0 first so the blob metadata row is created cleanly before parallel workers run
  const firstSlice = bytes.subarray(0, Math.min(CHUNK_RAW_BYTES, bytes.byteLength));
  await uploadSingleChunk(relayUrl, room, blobId, 0, totalChunks, firstSlice, mimeType, filename);

  if (totalChunks > 1) {
    let nextIndex = 1;
    const worker = async () => {
      while (true) {
        const i = nextIndex++;
        if (i >= totalChunks) return;
        const slice = bytes.subarray(i * CHUNK_RAW_BYTES, (i + 1) * CHUNK_RAW_BYTES);
        await uploadSingleChunk(relayUrl, room, blobId, i, totalChunks, slice, mimeType, filename);
      }
    };
    const workers = Array.from(
      { length: Math.min(CHUNK_CONCURRENCY, totalChunks - 1) },
      () => worker()
    );
    await Promise.all(workers);
  }

  return {
    blobId,
    mimeType,
    filename,
    sizeBytes: bytes.byteLength,
    totalChunks,
  };
}

function extractViewerPdfUrl(tabUrl) {
  if (!tabUrl) return "";
  if (tabUrl.startsWith(CHROME_PDF_VIEWER_PREFIX)) {
    try {
      const u = new URL(tabUrl);
      return u.searchParams.get("src") || u.searchParams.get("file") || "";
    } catch {
      return "";
    }
  }
  return tabUrl;
}

// --- Main Command Dispatcher ---

async function dispatchAction(action, params) {
  if (action === "get_status") {
    const active = await resolveTab().catch(() => null);
    let activeTab = null;
    if (active) {
      const blocked = isTabBlocked(active.url);
      activeTab = blocked
        ? { id: active.id, title: "[blocked by denylist]", url: "[blocked by denylist]", blocked: true }
        : { id: active.id, title: active.title, url: active.url, blocked: false };
    }
    return {
      connected: true,
      paused: Boolean(settings.paused),
      browser: await detectBrowserName(),
      extensionVersion: chrome.runtime.getManifest().version,
      allowEval: Boolean(settings.allowEval),
      room: settings.room || "default",
      activeTab,
    };
  }

  if (action === "detach_debugger") {
    if (typeof params.tabId === "number") {
      const detached = await cdp.detachTab(params.tabId);
      return { detached: detached ? 1 : 0 };
    }
    const count = await cdp.detachAll();
    return { detached: count };
  }

  if (settings.paused) {
    throw new Error("Automation is currently paused in the Antigravity Browser Bridge extension popup.");
  }

  switch (action) {
    case "list_tabs": {
      const tabs = await chrome.tabs.query({});
      return {
        tabs: tabs.map((t) => {
          const blocked = isTabBlocked(t.url);
          return {
            id: t.id,
            windowId: t.windowId,
            index: t.index,
            title: blocked ? "[blocked by denylist]" : t.title || "",
            url: blocked ? "[blocked by denylist]" : t.url || "",
            active: Boolean(t.active),
            pinned: Boolean(t.pinned),
            status: t.status || "",
            incognito: Boolean(t.incognito),
            ...(blocked ? { blocked: true } : {}),
          };
        }),
      };
    }

    case "open_tab": {
      if (!params.url || !/^https?:\/\//i.test(params.url)) {
        throw new Error("open_tab requires an http:// or https:// url.");
      }
      assertUrlAllowed(params.url);
      const tab = await chrome.tabs.create({
        url: params.url,
        active: params.active !== false,
      });
      const finalTab = params.waitForLoad === false ? tab : await waitForTabComplete(tab.id);
      if (isTabBlocked(finalTab.url)) {
        return {
          id: finalTab.id,
          title: "[blocked by denylist]",
          url: "[blocked by denylist]",
          status: finalTab.status,
          blocked: true,
          note: "Page redirected to a denylisted URL; further actions on this tab are blocked.",
        };
      }
      return { id: finalTab.id, title: finalTab.title, url: finalTab.url, status: finalTab.status };
    }

    case "navigate": {
      if (!params.url || !/^https?:\/\//i.test(params.url)) {
        throw new Error("navigate requires an http:// or https:// url.");
      }
      assertUrlAllowed(params.url);
      const tab = await resolveTab(params.tabId);
      assertUrlAllowed(tab.url);
      await chrome.tabs.update(tab.id, { url: params.url });
      const finalTab =
        params.waitForLoad === false
          ? await chrome.tabs.get(tab.id)
          : await waitForTabComplete(tab.id);
      if (isTabBlocked(finalTab.url)) {
        return {
          id: finalTab.id,
          title: "[blocked by denylist]",
          url: "[blocked by denylist]",
          status: finalTab.status,
          blocked: true,
          note: "Page redirected to a denylisted URL; further actions on this tab are blocked.",
        };
      }
      return { id: finalTab.id, title: finalTab.title, url: finalTab.url, status: finalTab.status };
    }

    case "activate_tab": {
      const tab = await resolveTab(params.tabId);
      assertUrlAllowed(tab.url);
      await chrome.tabs.update(tab.id, { active: true });
      await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
      return { id: tab.id, title: tab.title, url: tab.url };
    }

    case "close_tab": {
      if (typeof params.tabId !== "number") {
        throw new Error("close_tab requires tabId.");
      }
      const tab = await resolveTab(params.tabId);
      assertUrlAllowed(tab.url);
      await cdp.detachTab(params.tabId);
      await chrome.tabs.remove(params.tabId);
      return { closed: params.tabId };
    }

    case "get_page_content": {
      const tab = await resolveTab(params.tabId);
      assertUrlAllowed(tab.url);
      return execInTab(tab.id, pageSnapshot, [
        {
          maxTextChars: params.maxTextChars,
          includeLinks: params.includeLinks,
          includeInteractive: params.includeInteractive,
        },
      ]);
    }

    case "screenshot": {
      const tab = await resolveTab(params.tabId);
      assertUrlAllowed(tab.url, { allowPdfViewer: true });
      if (tab.url && tab.url.startsWith(CHROME_PDF_VIEWER_PREFIX)) {
        const innerUrl = extractViewerPdfUrl(tab.url);
        if (innerUrl) assertUrlAllowed(innerUrl);
      }
      const format = params.format === "png" ? "png" : "jpeg";
      const quality = Math.min(Math.max(Math.round(Number(params.quality) || 75), 20), 95);
      let shot;

      if (params.fullPage) {
        shot = await cdp.captureScreenshot(tab.id, { fullPage: true, format, quality });
      } else {
        // Fast path via captureVisibleTab if tab is active (no debugger banner needed)
        if (tab.active) {
          try {
            const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, {
              format,
              ...(format === "jpeg" ? { quality } : {}),
            });
            const b64 = dataUrl.split(",")[1] || "";
            shot = {
              data: b64,
              mimeType: format === "png" ? "image/png" : "image/jpeg",
              fullPage: false,
            };
          } catch {
            shot = await cdp.captureScreenshot(tab.id, { fullPage: false, format, quality });
          }
        } else {
          shot = await cdp.captureScreenshot(tab.id, { fullPage: false, format, quality });
        }
      }

      if (shot.data.length > INLINE_SCREENSHOT_LIMIT) {
        const bytes = base64ToBytes(shot.data);
        const uploaded = await uploadBlobBytes(
          bytes,
          shot.mimeType,
          `screenshot.${format === "png" ? "png" : "jpg"}`
        );
        return {
          ...uploaded,
          url: tab.url,
          title: tab.title,
          fullPage: shot.fullPage,
        };
      }

      return {
        data: shot.data,
        mimeType: shot.mimeType,
        url: tab.url,
        title: tab.title,
        fullPage: shot.fullPage,
      };
    }

    case "click": {
      const tab = await resolveTab(params.tabId);
      assertUrlAllowed(tab.url);
      let x = params.x;
      let y = params.y;
      let targetMeta = null;

      if (typeof x !== "number" || typeof y !== "number") {
        targetMeta = await execInTab(tab.id, pageResolveTarget, [
          { ref: params.ref, selector: params.selector, text: params.text },
        ]);
        if (!targetMeta?.found) {
          throw new Error(targetMeta?.error || "Click target not found.");
        }
        x = targetMeta.x;
        y = targetMeta.y;
      }

      await cdp.clickAt(tab.id, x, y, params.button || "left", params.clickCount || 1);
      return { clicked: true, x, y, target: targetMeta, url: tab.url };
    }

    case "type_text": {
      const tab = await resolveTab(params.tabId);
      assertUrlAllowed(tab.url);
      if (params.ref || params.selector) {
        const targetMeta = await execInTab(tab.id, pageResolveTarget, [
          { ref: params.ref, selector: params.selector, focus: false, selectAll: false },
        ]);
        if (!targetMeta?.found) {
          throw new Error(targetMeta?.error || "Type target not found.");
        }
        await cdp.clickAt(tab.id, targetMeta.x, targetMeta.y, "left", 1);
      }

      if (params.clear) {
        const isMac = (navigator.platform || "").toLowerCase().includes("mac");
        await cdp.pressKey(tab.id, isMac ? "Meta+a" : "Control+a");
        await cdp.pressKey(tab.id, "Backspace");
      }

      await cdp.insertText(tab.id, String(params.text ?? ""));
      if (params.pressEnter) {
        await cdp.pressKey(tab.id, "Enter");
      }
      return { typed: true, length: String(params.text ?? "").length, pressEnter: Boolean(params.pressEnter) };
    }

    case "press_key": {
      const tab = await resolveTab(params.tabId);
      assertUrlAllowed(tab.url);
      if (!params.key) throw new Error("press_key requires key.");
      await cdp.pressKey(tab.id, params.key);
      return { pressed: params.key };
    }

    case "select_option": {
      const tab = await resolveTab(params.tabId);
      assertUrlAllowed(tab.url);
      const res = await execInTab(tab.id, pageSelectOption, [
        { ref: params.ref, selector: params.selector, value: params.value },
      ]);
      if (!res?.ok) throw new Error(res?.error || "Failed to select option.");
      return res;
    }

    case "fill_form": {
      const tab = await resolveTab(params.tabId);
      assertUrlAllowed(tab.url);
      if (!Array.isArray(params.fields)) throw new Error("fill_form requires fields array.");
      const results = await execInTab(tab.id, pageFillForm, [params.fields]);

      let submitted = false;
      if (params.submitRef || params.submitSelector) {
        const targetMeta = await execInTab(tab.id, pageResolveTarget, [
          { ref: params.submitRef, selector: params.submitSelector },
        ]);
        if (!targetMeta?.found) {
          throw new Error(`Fields filled, but submit button not found: ${targetMeta?.error}`);
        }
        await cdp.clickAt(tab.id, targetMeta.x, targetMeta.y, "left", 1);
        submitted = true;
      }
      return { results, submitted };
    }

    case "scroll": {
      const tab = await resolveTab(params.tabId);
      assertUrlAllowed(tab.url);
      const res = await execInTab(tab.id, pageScroll, [params]);
      if (!res?.ok) throw new Error(res?.error || "Scroll failed.");
      return res;
    }

    case "wait_for": {
      const tab = await resolveTab(params.tabId);
      assertUrlAllowed(tab.url);
      const timeoutMs = Math.min(Math.max(Number(params.timeoutMs) || 15000, 500), 60000);
      const deadline = Date.now() + timeoutMs;

      while (Date.now() < deadline) {
        const current = await chrome.tabs.get(tab.id);
        // Re-check denylist on every poll in case the tab redirected to a blocked domain
        assertUrlAllowed(current.url);
        const check = await execInTab(tab.id, pageCheckWait, [
          {
            selector: params.selector,
            text: params.text,
            urlIncludes: params.urlIncludes,
          },
        ]).catch(() => ({ matched: false, url: current.url }));
        if (check?.matched) {
          return { matched: true, ...check };
        }
        await new Promise((r) => setTimeout(r, 400));
      }
      throw new Error(`Timed out after ${timeoutMs}ms waiting for condition.`);
    }

    case "fetch_pdf": {
      const tab = await resolveTab(params.tabId);
      const maxBytes = Math.min(Math.max(Number(params.maxBytes) || 26214400, 1024), 29 * 1024 * 1024);

      let targetUrl = params.url || extractViewerPdfUrl(tab.url);
      if (!targetUrl) {
        throw new Error("Could not determine PDF URL from this tab. Pass an explicit url parameter.");
      }

      // Restrict allowed schemes (file:// is additionally blocked by DEFAULT_DENYLIST unless explicitly removed)
      if (!/^(https?:\/\/|file:\/\/|blob:)/i.test(targetUrl)) {
        throw new Error("fetch_pdf only supports http://, https://, blob:, or explicitly allowed file:// PDF URLs.");
      }

      // If current page is an HTML wrapper containing an embedded PDF, discover it automatically
      if (
        !params.url &&
        !targetUrl.toLowerCase().includes(".pdf") &&
        /^https?:\/\//i.test(targetUrl)
      ) {
        assertUrlAllowed(targetUrl);
        const snap = await execInTab(tab.id, pageSnapshot, [
          { maxTextChars: 500, includeLinks: false, includeInteractive: false },
        ]).catch(() => null);
        if (snap?.pdfEmbeds?.length) {
          targetUrl = snap.pdfEmbeds[0];
        }
      }

      if (targetUrl.startsWith("blob:")) {
        assertUrlAllowed(tab.url);
        const res = await execInTab(tab.id, pageFetchBlobUrl, [targetUrl, maxBytes]);
        if (!res?.ok) throw new Error(res?.error || "Failed to fetch blob PDF from page.");
        const bytes = base64ToBytes(res.base64);
        if (!hasPdfMagicBytes(bytes)) {
          throw new Error(
            `Fetched blob resource is not a valid PDF (missing %PDF header, Content-Type: ${res.mimeType || "unknown"}).`
          );
        }
        const uploaded = await uploadBlobBytes(
          bytes,
          "application/pdf",
          guessFilename(tab.url || "blob.pdf", "application/pdf")
        );
        return { ...uploaded, sourceUrl: targetUrl, isPdf: true };
      }

      assertUrlAllowed(targetUrl);
      if (/^file:\/\//i.test(targetUrl) && !targetUrl.toLowerCase().split(/[?#]/)[0].endsWith(".pdf")) {
        throw new Error("Local file:// fetch_pdf requests must end with .pdf.");
      }

      let fetched;
      try {
        fetched = await fetch(targetUrl, { credentials: "include" });
      } catch (err) {
        throw new Error(
          `Could not fetch PDF (${targetUrl}). If it's a local file:// PDF, remove file:// from the extension denylist and enable "Allow access to file URLs" in chrome://extensions -> Details. Error: ${err?.message || err}`
        );
      }

      // Re-check denylist AFTER HTTP redirects so redirects to blocked domains cannot be exfiltrated
      if (fetched.url) {
        assertUrlAllowed(fetched.url);
      }

      if (!fetched.ok) {
        throw new Error(`HTTP ${fetched.status} ${fetched.statusText} fetching PDF: ${targetUrl}`);
      }

      const contentType = fetched.headers.get("content-type") || "application/pdf";
      const contentLen = Number(fetched.headers.get("content-length") || 0);
      if (contentLen > maxBytes) {
        throw new Error(`PDF is ${contentLen} bytes, exceeding maxBytes (${maxBytes}).`);
      }

      const buf = await fetched.arrayBuffer();
      if (buf.byteLength > maxBytes) {
        throw new Error(`PDF is ${buf.byteLength} bytes, exceeding maxBytes (${maxBytes}).`);
      }

      const bytes = new Uint8Array(buf);
      if (!hasPdfMagicBytes(bytes)) {
        throw new Error(
          `Fetched resource is not a valid PDF (Content-Type: ${contentType}, missing %PDF header). Refusing to upload non-PDF content; use get_page_content for HTML pages.`
        );
      }

      const filename = guessFilename(fetched.url || targetUrl, "application/pdf");
      const uploaded = await uploadBlobBytes(bytes, "application/pdf", filename);

      return {
        ...uploaded,
        sourceUrl: fetched.url || targetUrl,
        isPdf: true,
      };
    }

    case "eval_js": {
      if (!settings.allowEval) {
        throw new Error(
          "eval_js is disabled. Enable 'Allow arbitrary JS eval' in the Antigravity Browser Bridge extension popup."
        );
      }
      const tab = await resolveTab(params.tabId);
      assertUrlAllowed(tab.url);
      if (typeof params.code !== "string") throw new Error("eval_js requires code string.");
      const value = await cdp.evalInPage(tab.id, params.code);
      return { value };
    }

    default:
      throw new Error(`Unknown browser action: ${action}`);
  }
}

// --- Popup RPC & Keepalive Alarms ---

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    await ensureInit();
    switch (msg?.type) {
      case "get_state":
        return getPublicState();

      case "save_and_connect": {
        const cleanUrl = normalizeRelayUrl(msg.relayUrl);
        await saveSettings({
          relayUrl: cleanUrl,
          token: String(msg.token || "").trim(),
          room: String(msg.room || "default").trim() || "default",
          enabled: true,
        });
        disconnect();
        await connect();
        return getPublicState();
      }

      case "save_settings": {
        const patch = {};
        if (typeof msg.relayUrl === "string") patch.relayUrl = normalizeRelayUrl(msg.relayUrl);
        if (typeof msg.token === "string") patch.token = msg.token.trim();
        if (typeof msg.room === "string") patch.room = msg.room.trim() || "default";
        if (typeof msg.allowEval === "boolean") patch.allowEval = msg.allowEval;
        if (typeof msg.autoDetachMinutes === "number") patch.autoDetachMinutes = msg.autoDetachMinutes;
        if (Array.isArray(msg.denylist)) patch.denylist = msg.denylist;
        if (typeof msg.paused === "boolean") patch.paused = msg.paused;
        await saveSettings(patch);
        updateBadge();
        return getPublicState();
      }

      case "disconnect":
        await saveSettings({ enabled: false });
        disconnect();
        return getPublicState();

      case "toggle_pause":
        await saveSettings({ paused: !settings.paused });
        updateBadge();
        return getPublicState();

      case "detach_all": {
        const count = await cdp.detachAll();
        return { detached: count };
      }

      case "clear_log":
        await saveSettings({ log: [] });
        return getPublicState();

      case "test_health": {
        const url = normalizeRelayUrl(msg.relayUrl || settings.relayUrl);
        const token = String(msg.token ?? settings.token).trim();
        const room = encodeURIComponent(String(msg.room || settings.room || "default").trim() || "default");
        const res = await fetch(`${url}/api/status?room=${room}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        const body = await res.json().catch(() => ({}));
        return { ok: res.ok, status: res.status, body };
      }

      default:
        return { error: "Unknown message type" };
    }
  })()
    .then(sendResponse)
    .catch((err) => sendResponse({ error: String(err?.message || err) }));
  return true;
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  await ensureInit();

  if (cdp.isDetachAlarm(alarm.name)) {
    const tabId = cdp.getTabIdFromDetachAlarm(alarm.name);
    if (tabId !== null) {
      await cdp.detachTab(tabId);
    }
    return;
  }

  if (alarm.name !== "ag-keepalive") return;
  if (!settings.enabled) return;

  if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
    connect().catch(() => {});
  } else if (ws.readyState === WebSocket.OPEN && lastPongAt > 0 && Date.now() - lastPongAt > PONG_STALE_MS) {
    forceReconnect("Keepalive alarm detected stalled socket — reconnecting...");
  }
});

function ensureInit() {
  if (!initPromise) {
    initPromise = (async () => {
      await loadSettings();
      chrome.alarms.create("ag-keepalive", { periodInMinutes: 0.5 });
      updateBadge();
      if (settings.enabled && settings.relayUrl && settings.token) {
        connect().catch(() => {});
      }
    })().catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}

chrome.runtime.onInstalled.addListener(() => {
  ensureInit();
});

chrome.runtime.onStartup.addListener(() => {
  ensureInit();
});

ensureInit();
