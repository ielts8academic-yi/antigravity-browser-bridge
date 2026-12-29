import * as cdp from "./cdp.js";
import * as tabGroups from "./tab-groups.js";
import {
  overlayShowAction,
  overlayDispatch,
  overlaySetHidden,
  overlayClear,
} from "./agent-overlay.js";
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
  pageFindPdfEmbeds,
  pageWaitForCondition,
  pageOpenBlobPdf,
  pageReadBlobChunk,
  pageCloseBlob,
} from "./page-tools.js";

const DEFAULT_SETTINGS = {
  relayUrl: "",
  token: "",
  room: "default",
  enabled: false,
  paused: false,
  allowEval: false,
  autoDetachMinutes: 2,
  autoGroupTabs: true,
  defaultGroupTitle: tabGroups.DEFAULT_GROUP_TITLE,
  defaultGroupColor: tabGroups.DEFAULT_GROUP_COLOR,
  showAgentCursor: true,
  cursorGlideMs: 200,
  hideOverlayInScreenshots: true,
  followAgent: false,
  denylist: DEFAULT_DENYLIST,
  log: [],
};

const GROUP_COLOR_HEX = {
  grey: "#8b949e",
  blue: "#3b82f6",
  red: "#ef4444",
  yellow: "#eab308",
  green: "#22c55e",
  pink: "#ec4899",
  purple: "#a855f7",
  cyan: "#06b6d4",
  orange: "#f97316",
};

const MAX_LOG_ENTRIES = 25;
const CHUNK_RAW_BYTES = 512 * 1024; // 512 KiB raw binary per HTTP chunk
const CHUNK_CONCURRENCY = 3;
const INLINE_SCREENSHOT_LIMIT = 750_000; // base64 chars before chunked blob upload (safely under 900 KB WS guard)
const WS_SAFE_MAX_BYTES = 900_000; // Safe margin below Cloudflare Workers 1 MiB (1,048,576 B) WS limit
const CHUNK_UPLOAD_TIMEOUT_MS = 20_000;
const PDF_FETCH_TIMEOUT_MS = 30_000;
const HEALTH_TEST_TIMEOUT_MS = 8_000;
const OVERLAY_EXEC_TIMEOUT_MS = 5_000;
const SNAPSHOT_EXEC_TIMEOUT_MS = 15_000;
const BG_SCREENSHOT_TIMEOUT_MS = 10_000;
const FULLPAGE_SCREENSHOT_TIMEOUT_MS = 15_000;
const PING_INTERVAL_MS = 20_000;
const PONG_STALE_MS = 55_000;
const CONNECT_TIMEOUT_MS = 10_000;
const AUTH_TIMEOUT_MS = 10_000;
const HEARTBEAT_INTERVAL_MS = 5 * 60 * 1000; // 5 min sparse DO lastSeen refresh
const LOG_PERSIST_DEBOUNCE_MS = 500;
const SESSION_OVERLAY_TABS_KEY = "ag_overlay_tabs_v1";

const TAB_LOCKED_ACTIONS = new Set([
  "navigate",
  "activate_tab",
  "close_tab",
  "get_page_content",
  "screenshot",
  "click",
  "type_text",
  "press_key",
  "select_option",
  "fill_form",
  "scroll",
  "wait_for",
  "eval_js",
  "fetch_pdf",
]);

const DATA_PDF_RE = /^data:application\/pdf(?:;[^,]*)?;base64,/i;

const utf8Encoder = new TextEncoder();
const tabQueues = new Map(); // lockKey -> Promise
const activeCommands = new Map(); // cmdId -> AbortController

let settings = { ...DEFAULT_SETTINGS };
let ws = null;
let status = "disconnected"; // disconnected | connecting | connected | auth_error | paused | error
let lastError = "";
let pingTimer = null;
let heartbeatTimer = null;
let reconnectTimer = null;
let connectTimer = null;
let authTimer = null;
let connectPromise = null;
let wsAuthenticated = false;
let connectingAt = 0;
let authSentAt = 0;
let lastPingSentAt = 0;
let reconnectAttempt = 0;
let intentionalClose = false;
let hadSocketError = false;
let lastPongAt = 0;
let cachedBrowserName = null;
let logPersistTimer = null;
let initPromise = null;

async function loadSettings() {
  const stored = await chrome.storage.local.get(Object.keys(DEFAULT_SETTINGS));
  settings = { ...DEFAULT_SETTINGS, ...stored };
  if (!Array.isArray(settings.denylist)) settings.denylist = [...DEFAULT_DENYLIST];
  if (!Array.isArray(settings.log)) settings.log = [];
  settings.defaultGroupTitle = tabGroups.normalizeGroupTitle(settings.defaultGroupTitle);
  settings.defaultGroupColor = tabGroups.normalizeGroupColor(settings.defaultGroupColor);
  settings.cursorGlideMs = Math.min(Math.max(Number(settings.cursorGlideMs ?? 200) || 0, 0), 400);
  cdp.setAutoDetachMinutes(settings.autoDetachMinutes);
}

async function saveSettings(patch) {
  settings = { ...settings, ...patch };
  await chrome.storage.local.set(patch);
  if ("autoDetachMinutes" in patch) {
    cdp.setAutoDetachMinutes(settings.autoDetachMinutes);
  }
}

function flushLogPersist() {
  if (logPersistTimer) {
    clearTimeout(logPersistTimer);
    logPersistTimer = null;
  }
  return chrome.storage.local.set({ log: settings.log || [] }).catch(() => {});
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
  Promise.resolve(
    chrome.action.setBadgeText({ text: settings.paused && status === "connected" ? "||" : cfg.text })
  ).catch(() => {});
  Promise.resolve(
    chrome.action.setBadgeBackgroundColor({
      color: settings.paused && status === "connected" ? "#d29922" : cfg.color,
    })
  ).catch(() => {});
}

function broadcastState() {
  chrome.runtime
    .sendMessage({
      type: "state_update",
      state: getPublicState({ includeToken: false }),
    })
    .catch(() => {
      // popup not open
    });
}

function getPublicState({ includeToken = true } = {}) {
  const publicSettings = includeToken
    ? { ...settings }
    : (({ token: _t, ...rest }) => rest)(settings);
  return {
    status: settings.enabled && settings.paused && status === "connected" ? "paused" : status,
    rawStatus: status,
    lastError,
    settings: publicSettings,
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
  settings = {
    ...settings,
    log: [item, ...(settings.log || [])].slice(0, MAX_LOG_ENTRIES),
  };
  broadcastState();
  if (logPersistTimer) clearTimeout(logPersistTimer);
  logPersistTimer = setTimeout(() => {
    logPersistTimer = null;
    chrome.storage.local.set({ log: settings.log || [] }).catch(() => {});
  }, LOG_PERSIST_DEBOUNCE_MS);
}

async function detectBrowserName() {
  if (cachedBrowserName) return cachedBrowserName;
  try {
    if (navigator.brave && (await navigator.brave.isBrave())) {
      cachedBrowserName = "Brave";
      return cachedBrowserName;
    }
  } catch {
    // ignore
  }
  const ua = navigator.userAgent || "";
  if (ua.includes("Edg/")) cachedBrowserName = "Edge";
  else if (ua.includes("Chrome/")) cachedBrowserName = "Chrome";
  else cachedBrowserName = "Chromium";
  return cachedBrowserName;
}

function stopTimers() {
  if (pingTimer) {
    clearInterval(pingTimer);
    pingTimer = null;
  }
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (connectTimer) {
    clearTimeout(connectTimer);
    connectTimer = null;
  }
  if (authTimer) {
    clearTimeout(authTimer);
    authTimer = null;
  }
}

function sendPingNow(socket) {
  try {
    lastPingSentAt = Date.now();
    socket.send("ping");
  } catch {
    forceReconnect("WebSocket send failed — reconnecting...");
  }
}

function startKeepaliveTimers(socket) {
  if (pingTimer) clearInterval(pingTimer);
  if (heartbeatTimer) clearInterval(heartbeatTimer);

  // Send lightweight keepalive every 20s (answered at Cloudflare edge without waking DO)
  // and detect half-open zombie connections after sleep or network changes.
  pingTimer = setInterval(() => {
    if (ws !== socket || !wsAuthenticated) {
      stopTimers();
      return;
    }
    if (socket.readyState !== WebSocket.OPEN) return;
    if (Date.now() - lastPongAt > PONG_STALE_MS) {
      forceReconnect("Keepalive timeout — reconnecting...");
      return;
    }
    sendPingNow(socket);
  }, PING_INTERVAL_MS);

  // Sparse 5-min heartbeat keeps DO lastSeen fresh (<0.3% of free-tier daily quota)
  heartbeatTimer = setInterval(() => {
    if (ws !== socket || !wsAuthenticated || socket.readyState !== WebSocket.OPEN) return;
    try {
      socket.send(JSON.stringify({ type: "heartbeat" }));
    } catch {
      forceReconnect("Heartbeat send failed — reconnecting...");
    }
  }, HEARTBEAT_INTERVAL_MS);
}

function throwIfAborted(signal) {
  if (signal?.aborted) {
    throw signal.reason instanceof Error
      ? signal.reason
      : new Error(String(signal.reason || "Command cancelled"));
  }
}

function sleep(ms, signal) {
  if (ms <= 0) return Promise.resolve();
  if (signal?.aborted) {
    return Promise.reject(
      signal.reason instanceof Error ? signal.reason : new Error(String(signal.reason || "Cancelled"))
    );
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason instanceof Error ? signal.reason : new Error(String(signal.reason || "Cancelled")));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function utf8ByteLength(str) {
  // Fast path: 1 UTF-16 code unit encodes to at most 3 UTF-8 bytes
  if (str.length * 3 <= WS_SAFE_MAX_BYTES) return str.length;
  return utf8Encoder.encode(str).byteLength;
}

export function serializeSafeWsResponse(action, response) {
  let serialized;
  try {
    serialized = JSON.stringify(response);
  } catch (err) {
    return JSON.stringify({
      type: "res",
      id: response?.id,
      ok: false,
      error: `Failed to serialize response for "${action}": ${err?.message || err}`,
    });
  }

  const bytes = utf8ByteLength(serialized);
  if (bytes <= WS_SAFE_MAX_BYTES) return serialized;

  // Tier 1: Preserve refs/structure for get_page_content by trimming text first
  if (action === "get_page_content" && response?.ok && response.data && typeof response.data === "object") {
    const trimmed = { ...response.data, payloadTruncated: true };
    if (typeof trimmed.text === "string" && trimmed.text.length > 0) {
      const overheadBytes = utf8Encoder.encode(serialized).byteLength - utf8Encoder.encode(trimmed.text).byteLength;
      const budgetChars = Math.max(0, Math.floor((WS_SAFE_MAX_BYTES - overheadBytes - 4096) / 3));
      trimmed.text = trimmed.text.slice(0, budgetChars);
      trimmed.textTruncated = true;
    }
    let attempt = JSON.stringify({ ...response, data: trimmed });
    if (utf8ByteLength(attempt) <= WS_SAFE_MAX_BYTES) return attempt;

    // Secondary trim: cap links if page still huge
    if (Array.isArray(trimmed.links) && trimmed.links.length > 20) {
      trimmed.links = trimmed.links.slice(0, 20);
      attempt = JSON.stringify({ ...response, data: trimmed });
      if (utf8ByteLength(attempt) <= WS_SAFE_MAX_BYTES) return attempt;
    }
  }

  // Tier 2: Trim giant tracking query strings in list_tabs
  if (action === "list_tabs" && response?.ok && Array.isArray(response.data?.tabs)) {
    const trimmedTabs = response.data.tabs.map((t) => ({
      ...t,
      title: typeof t.title === "string" ? t.title.slice(0, 160) : t.title,
      url: typeof t.url === "string" && t.url.length > 512 ? `${t.url.slice(0, 512)}…` : t.url,
    }));
    const attempt = JSON.stringify({
      ...response,
      data: { ...response.data, tabs: trimmedTabs, urlsTruncated: true },
    });
    if (utf8ByteLength(attempt) <= WS_SAFE_MAX_BYTES) return attempt;
  }

  // Tier 3: Clean non-fatal error instead of dropping the WebSocket
  const exactBytes = utf8Encoder.encode(serialized).byteLength;
  return JSON.stringify({
    type: "res",
    id: response?.id,
    ok: false,
    error: `Response for "${action}" (${exactBytes.toLocaleString("en-US")} bytes) exceeds the 900 KB WebSocket limit. Narrow your query or return a smaller result.`,
  });
}

function sendSafeResponse(socket, action, response) {
  if (ws !== socket || socket.readyState !== WebSocket.OPEN) return;
  const payload = serializeSafeWsResponse(action, response);
  try {
    socket.send(payload);
  } catch {
    forceReconnect("WebSocket send failed — reconnecting...");
  }
}

function withTabLock(lockKey, signal, fn) {
  const prev = tabQueues.get(lockKey) || Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(() => {
      throwIfAborted(signal);
      return fn();
    });
  tabQueues.set(lockKey, next);
  next
    .finally(() => {
      if (tabQueues.get(lockKey) === next) {
        tabQueues.delete(lockKey);
      }
    })
    .catch(() => {});
  return next;
}

function abortAllActiveCommands(reason = "WebSocket disconnected") {
  const err = new Error(reason);
  for (const ctrl of activeCommands.values()) {
    try {
      ctrl.abort(err);
    } catch {
      // ignore
    }
  }
  activeCommands.clear();
}

async function resolveLockKey(action, params) {
  if (!TAB_LOCKED_ACTIONS.has(action)) return null;
  if (
    action === "fetch_pdf" &&
    params.url &&
    !String(params.url).startsWith("blob:") &&
    !DATA_PDF_RE.test(String(params.url)) &&
    typeof params.tabId !== "number"
  ) {
    return null; // Standalone URL fetch doesn't touch any tab (P1-5)
  }
  if (typeof params.tabId === "number") return `tab:${params.tabId}`;
  const active = await resolveTab().catch(() => null);
  return active ? `tab:${active.id}` : "tab:active";
}

function disconnect(reason = "") {
  intentionalClose = true;
  hadSocketError = false;
  wsAuthenticated = false;
  connectingAt = 0;
  authSentAt = 0;
  lastPingSentAt = 0;
  stopTimers();
  abortAllActiveCommands(reason || "WebSocket disconnected");
  lastPongAt = 0;
  chrome.alarms.clear("ag-reconnect").catch(() => {});
  if (logPersistTimer) {
    flushLogPersist();
  }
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
  wsAuthenticated = false;
  connectingAt = 0;
  authSentAt = 0;
  lastPingSentAt = 0;
  stopTimers();
  abortAllActiveCommands(reason);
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
  const base = Math.min(1000 * Math.pow(2, reconnectAttempt), 30000);
  const jitter = Math.round(base * (0.8 + Math.random() * 0.4));
  reconnectAttempt++;
  if (jitter <= 15000) {
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect().catch(() => {});
    }, jitter);
  }
  // Always backstop with an MV3 alarm so SW termination never strands reconnects
  try {
    chrome.alarms.create("ag-reconnect", {
      delayInMinutes: Math.max(jitter / 60000, 0.5),
    });
  } catch {
    // ignore
  }
}

async function connect({ force = false } = {}) {
  await ensureInit();
  if (connectPromise) {
    if (!force) return connectPromise;
    await connectPromise.catch(() => {});
  }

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
  hadSocketError = false;
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    return;
  }

  connectPromise = (async () => {
  try {
    stopTimers();
    wsAuthenticated = false;
    connectingAt = 0;
    authSentAt = 0;
    lastPingSentAt = 0;
    setStatus("connecting");

    const browser = await detectBrowserName();
    if (intentionalClose || !settings.enabled) return;
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    let socket;
    try {
      socket = new WebSocket(toWsUrl(relayUrl, settings.room));
    } catch (err) {
      setStatus("error", String(err?.message || err));
      scheduleReconnect();
      return;
    }

    ws = socket;
    connectingAt = Date.now();
    lastPongAt = connectingAt;
    lastPingSentAt = 0;

    connectTimer = setTimeout(() => {
      if (ws === socket && socket.readyState === WebSocket.CONNECTING) {
        forceReconnect("WebSocket handshake timed out — reconnecting...");
      }
    }, CONNECT_TIMEOUT_MS);

    socket.addEventListener("open", () => {
      if (ws !== socket || socket.readyState !== WebSocket.OPEN) return;
      if (connectTimer) {
        clearTimeout(connectTimer);
        connectTimer = null;
      }
      lastPongAt = Date.now();
      authSentAt = Date.now();
      const manifest = chrome.runtime.getManifest();
      try {
        socket.send(
          JSON.stringify({
            type: "auth",
            token: settings.token,
            browserInfo: {
              browser,
              extensionVersion: manifest.version,
              userAgent: navigator.userAgent,
              platform: navigator.userAgentData?.platform || navigator.platform || "",
            },
          })
        );
      } catch {
        forceReconnect("Failed to send auth frame — reconnecting...");
        return;
      }

      authTimer = setTimeout(() => {
        if (ws === socket && !wsAuthenticated) {
          forceReconnect("Relay auth timed out — reconnecting...");
        }
      }, AUTH_TIMEOUT_MS);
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
        if (authTimer) {
          clearTimeout(authTimer);
          authTimer = null;
        }
        wsAuthenticated = true;
        hadSocketError = false;
        reconnectAttempt = 0;
        chrome.alarms.clear("ag-reconnect").catch(() => {});
        setStatus("connected");
        startKeepaliveTimers(socket);
        return;
      }

      if (msg.type === "auth_error") {
        if (authTimer) {
          clearTimeout(authTimer);
          authTimer = null;
        }
        wsAuthenticated = false;
        intentionalClose = true;
        stopTimers();
        abortAllActiveCommands(msg.error || "Authentication failed");
        chrome.alarms.clear("ag-reconnect").catch(() => {});
        setStatus("auth_error", msg.error || "Invalid secret token.");
        return;
      }

      if (msg.type === "cancel" && typeof msg.id === "string") {
        const ctrl = activeCommands.get(msg.id);
        if (ctrl) {
          ctrl.abort(new Error(msg.reason || "Cancelled by relay"));
        }
        return;
      }

      if (msg.type === "cmd" && typeof msg.id === "string") {
        const started = Date.now();
        const ctrl = new AbortController();
        activeCommands.set(msg.id, ctrl);
        const params = msg.params || {};
        let response;
        try {
          const lockKey = await resolveLockKey(msg.action, params);
          const run = () => dispatchAction(msg.action, params, ctrl.signal);
          const data = lockKey ? await withTabLock(lockKey, ctrl.signal, run) : await run();
          response = { type: "res", id: msg.id, ok: true, data };
          appendLog({
            action: msg.action,
            target: summarizeTarget(params, data),
            ok: true,
            ms: Date.now() - started,
          }).catch(() => {});
        } catch (err) {
          const errMsg = String(err?.message || err);
          response = { type: "res", id: msg.id, ok: false, error: errMsg };
          appendLog({
            action: msg.action,
            target: summarizeTarget(params),
            ok: false,
            ms: Date.now() - started,
            error: errMsg,
          }).catch(() => {});
        } finally {
          activeCommands.delete(msg.id);
        }

        if (!ctrl.signal.aborted) {
          sendSafeResponse(socket, msg.action, response);
        }
      }
    });

    socket.addEventListener("close", (event) => {
      if (ws !== socket) return;
      const wasAuthenticated = wsAuthenticated;
      const sawError = hadSocketError;
      ws = null;
      wsAuthenticated = false;
      hadSocketError = false;
      connectingAt = 0;
      authSentAt = 0;
      lastPingSentAt = 0;
      stopTimers();
      abortAllActiveCommands(event.reason || "WebSocket closed");
      lastPongAt = 0;
      if (event.code === 4001) {
        intentionalClose = true;
        chrome.alarms.clear("ag-reconnect").catch(() => {});
        setStatus("auth_error", event.reason || "Authentication failed. Check your RELAY_TOKEN.");
        return;
      }
      if (!intentionalClose && settings.enabled) {
        if (!wasAuthenticated && sawError) {
          setStatus("error", event.reason || "WebSocket connection failed — retrying...");
        } else {
          setStatus("disconnected", event.reason || "Connection lost — reconnecting...");
        }
        scheduleReconnect();
      } else {
        setStatus("disconnected");
      }
    });

    socket.addEventListener("error", () => {
      if (ws !== socket || intentionalClose || status === "auth_error") return;
      hadSocketError = true;
    });
  } finally {
    connectPromise = null;
  }
  })();
  return connectPromise;
}

function summarizeTarget(params, data) {
  if (params.url) return params.url;
  if (params.ref) return `ref:${params.ref}`;
  if (params.selector) return params.selector;
  if (params.key) return `key:${params.key}`;
  if (params.title || params.groupTitle) return `group:${params.title || params.groupTitle}`;
  if (data?.title && data?.groupId !== undefined) return `group:${data.title} (#${data.groupId})`;
  if (data?.url) return data.url;
  if (params.tabId) return `tab:${params.tabId}`;
  if (Array.isArray(params.tabIds) && params.tabIds.length) return `tabs:${params.tabIds.join(",")}`;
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

function isSameDocumentUrl(prevUrl, nextUrl) {
  if (!prevUrl || !nextUrl) return false;
  try {
    const a = new URL(prevUrl);
    const b = new URL(nextUrl);
    // Hash-only jump is same-document; identical URL triggers a full reload in Chrome.
    return (
      a.origin === b.origin &&
      a.pathname === b.pathname &&
      a.search === b.search &&
      a.hash !== b.hash
    );
  } catch {
    return false;
  }
}

/**
 * Registers listeners BEFORE navigation begins (for `navigate`) or immediately after `tabs.create`
 * (for `open_tab`), avoiding check-before-listen races, premature old-"complete" returns,
 * and 20s hangs when a tab closes mid-load.
 */
function prepareTabLoadWaiter(
  tabId,
  {
    timeoutMs = 20000,
    expectStart = false,
    previousUrl = "",
    targetUrl = "",
    startGraceMs = 1500,
    signal = undefined,
  } = {}
) {
  let done = false;
  let sawLoading = false;
  let sawUrlChange = false;
  let resolveFn;
  let rejectFn;
  let mainTimer = null;
  let graceTimer = null;

  const sameDoc = expectStart && isSameDocumentUrl(previousUrl, targetUrl);

  const onAbort = () => {
    if (done) return;
    done = true;
    cleanup();
    const err =
      signal?.reason instanceof Error
        ? signal.reason
        : new Error(String(signal?.reason || "Navigation cancelled"));
    rejectFn(err);
  };

  const cleanup = () => {
    if (mainTimer) {
      clearTimeout(mainTimer);
      mainTimer = null;
    }
    if (graceTimer) {
      clearTimeout(graceTimer);
      graceTimer = null;
    }
    if (signal) {
      signal.removeEventListener("abort", onAbort);
    }
    chrome.tabs.onUpdated.removeListener(onUpdated);
    chrome.tabs.onRemoved.removeListener(onRemoved);
  };

  const finishWithLiveTab = async (fallbackTab = null) => {
    if (done) return;
    done = true;
    cleanup();
    const live = await chrome.tabs.get(tabId).catch(() => fallbackTab);
    if (!live) {
      rejectFn(new Error(`Tab ${tabId} closed during navigation.`));
      return;
    }
    resolveFn(live);
  };

  const onUpdated = (updatedId, info, updatedTab) => {
    if (done || updatedId !== tabId) return;
    if (info.status === "loading") {
      sawLoading = true;
      if (graceTimer) {
        clearTimeout(graceTimer);
        graceTimer = null;
      }
    }
    if (info.url && info.url !== previousUrl) {
      sawUrlChange = true;
    }
    if (sameDoc && sawUrlChange) {
      finishWithLiveTab(updatedTab);
      return;
    }
    if (info.status === "complete") {
      if (!expectStart || sawLoading || sawUrlChange) {
        finishWithLiveTab(updatedTab);
      }
    }
  };

  const onRemoved = (removedId) => {
    if (done || removedId !== tabId) return;
    done = true;
    cleanup();
    rejectFn(new Error(`Tab ${tabId} was closed before navigation completed.`));
  };

  // Register listeners SYNCHRONOUSLY before caller invokes chrome.tabs.update()
  chrome.tabs.onUpdated.addListener(onUpdated);
  chrome.tabs.onRemoved.addListener(onRemoved);
  if (signal) {
    signal.addEventListener("abort", onAbort, { once: true });
  }

  const promise = new Promise((resolve, reject) => {
    resolveFn = resolve;
    rejectFn = reject;
  });

  const start = async () => {
    if (signal?.aborted) {
      onAbort();
      return promise;
    }
    if (done) return promise;

    mainTimer = setTimeout(() => {
      finishWithLiveTab(null);
    }, timeoutMs);

    if (sameDoc) {
      graceTimer = setTimeout(() => finishWithLiveTab(null), 300);
      return promise;
    }

    // Re-check current tab state AFTER listeners are already registered (closes missed-event window)
    const live = await chrome.tabs.get(tabId).catch(() => null);
    if (!live) {
      if (!done) {
        done = true;
        cleanup();
        rejectFn(new Error(`Tab ${tabId} was closed before navigation completed.`));
      }
      return promise;
    }

    if (live.status === "loading") {
      sawLoading = true;
    }
    if (live.url && live.url !== previousUrl) {
      sawUrlChange = true;
    }

    if (!expectStart) {
      const isTransientBlank =
        (!live.url || live.url === "about:blank") &&
        targetUrl &&
        !targetUrl.startsWith("about:");
      if (live.status === "complete" && !isTransientBlank) {
        finishWithLiveTab(live);
      }
    } else {
      if (live.status === "complete" && sawUrlChange) {
        finishWithLiveTab(live);
      } else if (!sawLoading) {
        // Fallback for 204 / download / cancelled nav that never enters "loading"
        graceTimer = setTimeout(async () => {
          if (done || sawLoading) return;
          const current = await chrome.tabs.get(tabId).catch(() => null);
          if (!current || current.status === "complete") {
            finishWithLiveTab(current);
          }
        }, startGraceMs);
      }
    }

    return promise;
  };

  const cancel = () => {
    if (done) return;
    done = true;
    cleanup();
  };

  return { start, cancel };
}

async function raceScriptExecution(runPromise, tabId, { timeoutMs = 0, signal = undefined } = {}) {
  if (timeoutMs > 0 || signal) {
    runPromise.catch(() => {});
    let timer = null;
    let onAbort = null;
    try {
      return await Promise.race([
        runPromise,
        new Promise((_, reject) => {
          if (timeoutMs > 0) {
            timer = setTimeout(() => {
              reject(new Error(`Timed out after ${timeoutMs}ms running script in tab ${tabId}.`));
            }, timeoutMs);
          }
          if (signal) {
            onAbort = () => {
              reject(
                signal.reason instanceof Error
                  ? signal.reason
                  : new Error(String(signal.reason || "Command cancelled"))
              );
            };
            signal.addEventListener("abort", onAbort, { once: true });
          }
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
      if (signal && onAbort) signal.removeEventListener("abort", onAbort);
    }
  }
  return runPromise;
}

async function execInTab(tabId, func, args = [], { timeoutMs = 0, injectImmediately = false, signal = undefined } = {}) {
  throwIfAborted(signal);
  const details = {
    target: { tabId },
    func,
    args,
    ...(injectImmediately ? { injectImmediately: true } : {}),
  };
  const results = await raceScriptExecution(chrome.scripting.executeScript(details), tabId, {
    timeoutMs,
    signal,
  });

  if (!results || results.length === 0) {
    throw new Error("Script execution returned no result (page may be restricted).");
  }
  return results[0].result;
}

// --- On-Demand Isolated-World Page Helpers (P2-2) ---

const helperInjectedTabs = new Set();

async function injectPageHelpers(tabId, { timeoutMs = 0, injectImmediately = false, signal = undefined } = {}) {
  throwIfAborted(signal);
  const helperTimeout = timeoutMs > 0 ? Math.min(timeoutMs, 5000) : 5000;
  const details = {
    target: { tabId },
    files: ["page-helpers.js"],
    ...(injectImmediately ? { injectImmediately: true } : {}),
  };
  await raceScriptExecution(chrome.scripting.executeScript(details), tabId, {
    timeoutMs: helperTimeout,
    signal,
  });
  helperInjectedTabs.add(tabId);
}

export async function execPageTool(tabId, func, args = [], opts = {}) {
  if (!helperInjectedTabs.has(tabId)) {
    await injectPageHelpers(tabId, opts);
  }
  const res = await execInTab(tabId, func, args, opts);
  // Self-heal if page navigated silently (e.g. fast SPA/bfcache reload) and wiped window.__agPageHelpers
  if (res && res.__agNeedsHelpers) {
    helperInjectedTabs.delete(tabId);
    await injectPageHelpers(tabId, opts);
    return execInTab(tabId, func, args, opts);
  }
  return res;
}

// --- Session-persisted Overlay Tab Registry (P0-5) ---

const overlayTabs = new Set();
let overlayTabsLoadPromise = null;

function ensureOverlayTabsLoaded() {
  if (!overlayTabsLoadPromise) {
    overlayTabsLoadPromise = (async () => {
      try {
        if (chrome.storage?.session) {
          const data = await chrome.storage.session.get(SESSION_OVERLAY_TABS_KEY);
          const ids = Array.isArray(data?.[SESSION_OVERLAY_TABS_KEY])
            ? data[SESSION_OVERLAY_TABS_KEY]
            : [];
          for (const id of ids) {
            if (typeof id === "number") overlayTabs.add(id);
          }
        }
      } catch {
        overlayTabsLoadPromise = null;
      }
    })();
  }
  return overlayTabsLoadPromise;
}

async function persistOverlayTabs() {
  try {
    if (chrome.storage?.session) {
      await chrome.storage.session.set({
        [SESSION_OVERLAY_TABS_KEY]: Array.from(overlayTabs),
      });
    }
  } catch {
    // ignore
  }
}

async function hasTrackedOverlay(tabId) {
  await ensureOverlayTabsLoaded();
  return overlayTabs.has(tabId);
}

async function trackOverlayTab(tabId) {
  if (typeof tabId !== "number") return;
  await ensureOverlayTabsLoaded();
  if (!overlayTabs.has(tabId)) {
    overlayTabs.add(tabId);
    await persistOverlayTabs();
  }
}

async function untrackOverlayTab(tabId) {
  if (typeof tabId !== "number") return;
  await ensureOverlayTabsLoaded();
  if (overlayTabs.delete(tabId)) {
    await persistOverlayTabs();
  }
}

if (typeof chrome !== "undefined" && chrome.tabs?.onRemoved) {
  chrome.tabs.onRemoved.addListener((tabId) => {
    helperInjectedTabs.delete(tabId);
    untrackOverlayTab(tabId).catch(() => {});
  });
}

if (typeof chrome !== "undefined" && chrome.tabs?.onUpdated) {
  chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo?.status === "loading") {
      helperInjectedTabs.delete(tabId);
      untrackOverlayTab(tabId).catch(() => {});
    }
  });
}

// --- Agent UX Helpers: Tab Grouping, Visual Cursor Overlay & Follow-Agent ---

function getOverlayAccentColor(overrideColor) {
  const key = tabGroups.normalizeGroupColor(
    overrideColor || settings.defaultGroupColor,
    tabGroups.DEFAULT_GROUP_COLOR
  );
  return GROUP_COLOR_HEX[key] || "#3b82f6";
}

export async function resolveOverlayAccent(payload = {}) {
  if (payload.accentColor) return payload.accentColor;
  let colorName = payload.groupColor;
  if (!colorName && typeof payload.groupId === "number" && payload.groupId >= 0) {
    colorName = await tabGroups.getGroupColor(payload.groupId);
  }
  return getOverlayAccentColor(colorName);
}

function shortLabel(text, fallback = "element") {
  const clean = String(text || "")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return fallback;
  return clean.length > 36 ? `${clean.slice(0, 35)}…` : clean;
}

async function maybeAutoGroupTab(tab, params = {}) {
  if (!tab) return { grouped: false, reason: "no_tab" };
  return tabGroups.ensureTabGrouped(tab, {
    autoGroupEnabled: settings.autoGroupTabs !== false,
    explicitGroupFlag: params.group,
    title: params.groupTitle,
    color: params.groupColor,
    defaultTitle: settings.defaultGroupTitle,
    defaultColor: settings.defaultGroupColor,
  });
}

async function maybeFollowTab(tab) {
  if (!settings.followAgent || !tab || typeof tab.id !== "number") return;
  try {
    if (!tab.active) {
      await chrome.tabs.update(tab.id, { active: true });
    }
    if (typeof tab.windowId === "number") {
      await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
    }
  } catch {
    // non-fatal
  }
}

async function showOverlayOnTab(tabId, payload = {}, { waitForGlide = false, tabActive = true, signal = undefined } = {}) {
  if (!settings.showAgentCursor || typeof tabId !== "number") return;
  if (signal?.aborted) return;
  const configuredGlide = Math.min(Math.max(Number(settings.cursorGlideMs ?? 200) || 0, 0), 400);
  // Skip animation delay completely on background tabs where the user cannot see the glide
  const effectiveGlide = tabActive
    ? payload.glideMs !== undefined
      ? payload.glideMs
      : configuredGlide
    : 0;
  const accentColor = await resolveOverlayAccent(payload);
  const fullPayload = { ...payload, glideMs: effectiveGlide, accentColor };
  const execOpts = { timeoutMs: OVERLAY_EXEC_TIMEOUT_MS, injectImmediately: true, signal };

  try {
    let res = null;
    if (await hasTrackedOverlay(tabId)) {
      res = await execInTab(tabId, overlayDispatch, [fullPayload], execOpts);
    }
    if (!res || res.needsBootstrap) {
      res = await execInTab(tabId, overlayShowAction, [fullPayload], execOpts);
    }
    if (res?.ok) {
      await trackOverlayTab(tabId);
    }
    if (waitForGlide && tabActive && effectiveGlide > 0) {
      await sleep(effectiveGlide, signal);
    }
  } catch {
    // Restricted pages (PDF viewer, chrome://, Web Store) or timed-out loading tabs — skip silently
  }
}

async function setOverlayHiddenOnTab(tabId, hidden, timeoutMs = 1500) {
  if (typeof tabId !== "number") return false;
  let timer = null;
  try {
    const res = await Promise.race([
      execInTab(tabId, overlaySetHidden, [Boolean(hidden)], { injectImmediately: true }),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve({ ok: false, timedOut: true }), timeoutMs);
      }),
    ]);
    return Boolean(res?.existed);
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function clearOverlayOnTab(tabId, timeoutMs = 1500) {
  if (typeof tabId !== "number") return false;
  let timer = null;
  try {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab || tab.discarded || !tab.url || !/^https?:\/\//i.test(tab.url) || isTabBlocked(tab.url)) {
      await untrackOverlayTab(tabId);
      return false;
    }
    const res = await Promise.race([
      execInTab(tabId, overlayClear, [], { injectImmediately: true }),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve({ cleared: false, timedOut: true }), timeoutMs);
      }),
    ]);
    await untrackOverlayTab(tabId);
    return Boolean(res?.cleared);
  } catch {
    await untrackOverlayTab(tabId);
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function clearOverlayAllTabs() {
  await ensureOverlayTabsLoaded();
  const targetIds = Array.from(overlayTabs);
  if (targetIds.length === 0) return 0;

  const settled = await Promise.allSettled(
    targetIds.map((id) => clearOverlayOnTab(id, 1500))
  );
  let cleared = 0;
  for (const r of settled) {
    if (r.status === "fulfilled" && r.value) cleared++;
  }
  return cleared;
}

// --- Binary / Blob chunk upload helpers ---

function base64ToBytes(b64) {
  if (typeof Uint8Array.fromBase64 === "function") {
    return Uint8Array.fromBase64(b64);
  }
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

function makeTimeoutSignal(timeoutMs, parentSignal) {
  const timeoutSignal =
    typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
      ? AbortSignal.timeout(timeoutMs)
      : null;

  if (parentSignal && timeoutSignal && typeof AbortSignal.any === "function") {
    return AbortSignal.any([parentSignal, timeoutSignal]);
  }
  return parentSignal || timeoutSignal || undefined;
}

function isRetryableHttpStatus(status) {
  return status === 408 || status === 429 || status >= 500;
}

async function uploadSingleChunk(
  relayUrl,
  room,
  blobId,
  index,
  totalChunks,
  slice,
  mimeType,
  filename,
  parentSignal
) {
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    throwIfAborted(parentSignal);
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
        signal: makeTimeoutSignal(CHUNK_UPLOAD_TIMEOUT_MS, parentSignal),
      });
      if (!res.ok) {
        const err = new Error(`Chunk ${index + 1}/${totalChunks} failed: HTTP ${res.status}`);
        err.httpStatus = res.status;
        if (!isRetryableHttpStatus(res.status)) {
          err.nonRetryable = true;
          throw err;
        }
        throw err;
      }
      return;
    } catch (err) {
      lastErr = err;
      if (parentSignal?.aborted || err?.nonRetryable) {
        throw err;
      }
      if (attempt < 2) {
        await sleep(400 * (attempt + 1), parentSignal);
      }
    }
  }
  throw lastErr;
}

async function deleteBlobBestEffort(relayUrl, room, blobId) {
  try {
    await fetch(`${relayUrl}/api/blob/${encodeURIComponent(blobId)}?room=${room}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${settings.token}` },
      signal: makeTimeoutSignal(4000),
    });
  } catch {
    // Best-effort cleanup; DO 30-min alarm still guarantees purge
  }
}

async function uploadBlobBytes(bytes, mimeType, filename, parentSignal) {
  const relayUrl = normalizeRelayUrl(settings.relayUrl);
  const room = encodeURIComponent(settings.room || "default");
  const blobId = crypto.randomUUID().replace(/-/g, "");
  const totalChunks = Math.max(1, Math.ceil(bytes.byteLength / CHUNK_RAW_BYTES));
  let chunk0Uploaded = false;

  try {
    // Upload chunk 0 first so the blob metadata row is created cleanly before parallel workers run
    const firstSlice = bytes.subarray(0, Math.min(CHUNK_RAW_BYTES, bytes.byteLength));
    await uploadSingleChunk(
      relayUrl,
      room,
      blobId,
      0,
      totalChunks,
      firstSlice,
      mimeType,
      filename,
      parentSignal
    );
    chunk0Uploaded = true;

    if (totalChunks > 1) {
      let nextIndex = 1;
      const worker = async () => {
        while (true) {
          throwIfAborted(parentSignal);
          const i = nextIndex++;
          if (i >= totalChunks) return;
          const slice = bytes.subarray(i * CHUNK_RAW_BYTES, (i + 1) * CHUNK_RAW_BYTES);
          await uploadSingleChunk(
            relayUrl,
            room,
            blobId,
            i,
            totalChunks,
            slice,
            mimeType,
            filename,
            parentSignal
          );
        }
      };
      const workers = Array.from(
        { length: Math.min(CHUNK_CONCURRENCY, totalChunks - 1) },
        () => worker()
      );
      await Promise.all(workers);
    }
  } catch (err) {
    if (chunk0Uploaded) {
      await deleteBlobBestEffort(relayUrl, room, blobId);
    }
    throw err;
  }

  return {
    blobId,
    mimeType,
    filename,
    sizeBytes: bytes.byteLength,
    totalChunks,
  };
}

async function uploadBlobFromPage(tabId, handleId, sizeBytes, mimeType, filename, parentSignal) {
  const relayUrl = normalizeRelayUrl(settings.relayUrl);
  const room = encodeURIComponent(settings.room || "default");
  const blobId = crypto.randomUUID().replace(/-/g, "");
  const totalChunks = Math.max(1, Math.ceil(sizeBytes / CHUNK_RAW_BYTES));
  let chunk0Uploaded = false;

  const pullAndUpload = async (i) => {
    throwIfAborted(parentSignal);
    const offset = i * CHUNK_RAW_BYTES;
    const len = Math.min(CHUNK_RAW_BYTES, sizeBytes - offset);
    const chunkRes = await execInTab(tabId, pageReadBlobChunk, [handleId, offset, len], {
      timeoutMs: CHUNK_UPLOAD_TIMEOUT_MS,
      injectImmediately: true,
      signal: parentSignal,
    });
    if (!chunkRes?.ok) {
      throw new Error(chunkRes?.error || `Failed to read blob chunk ${i + 1}/${totalChunks}`);
    }
    const bytes = base64ToBytes(chunkRes.base64);
    await uploadSingleChunk(
      relayUrl,
      room,
      blobId,
      i,
      totalChunks,
      bytes,
      mimeType,
      filename,
      parentSignal
    );
  };

  try {
    await pullAndUpload(0);
    chunk0Uploaded = true;

    if (totalChunks > 1) {
      let nextIndex = 1;
      const worker = async () => {
        while (true) {
          throwIfAborted(parentSignal);
          const i = nextIndex++;
          if (i >= totalChunks) return;
          await pullAndUpload(i);
        }
      };
      const workers = Array.from(
        { length: Math.min(CHUNK_CONCURRENCY, totalChunks - 1) },
        () => worker()
      );
      await Promise.all(workers);
    }
  } catch (err) {
    if (chunk0Uploaded) {
      await deleteBlobBestEffort(relayUrl, room, blobId);
    }
    throw err;
  }

  return {
    blobId,
    mimeType,
    filename,
    sizeBytes,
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

async function captureScreenshotBounded(tabId, { fullPage = false, format = "jpeg", quality = 75 } = {}, signal = undefined) {
  const perAttemptMs = fullPage ? FULLPAGE_SCREENSHOT_TIMEOUT_MS : BG_SCREENSHOT_TIMEOUT_MS;
  const maxAttempts = 2;
  let lastErr = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    throwIfAborted(signal);
    let timer = null;
    let onAbort = null;
    try {
      const shotPromise = cdp.captureScreenshot(tabId, { fullPage, format, quality });
      shotPromise.catch(() => {});
      return await Promise.race([
        shotPromise,
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            const err = new Error(
              `Screenshot attempt ${attempt}/${maxAttempts} timed out after ${perAttemptMs}ms.`
            );
            err.isShotTimeout = true;
            reject(err);
          }, perAttemptMs);
          if (signal) {
            onAbort = () => {
              reject(
                signal.reason instanceof Error
                  ? signal.reason
                  : new Error(String(signal.reason || "Command cancelled"))
              );
            };
            signal.addEventListener("abort", onAbort, { once: true });
          }
        }),
      ]);
    } catch (err) {
      lastErr = err;
      if (signal?.aborted || !err?.isShotTimeout) {
        throw err;
      }
    } finally {
      if (timer) clearTimeout(timer);
      if (signal && onAbort) signal.removeEventListener("abort", onAbort);
    }
  }

  throw new Error(
    `Background screenshot timed out twice (${perAttemptMs}ms each) because Chromium/Brave throttled the hidden tab's compositor. Retry, activate the tab first, or use get_page_content. (${lastErr?.message || "timeout"})`
  );
}

// --- Main Command Dispatcher ---

async function dispatchAction(action, params, signal = undefined) {
  throwIfAborted(signal);

  if (action === "get_status") {
    const active = await resolveTab().catch(() => null);
    let activeTab = null;
    if (active) {
      const blocked = isTabBlocked(active.url);
      activeTab = blocked
        ? { id: active.id, title: "[blocked by denylist]", url: "[blocked by denylist]", blocked: true }
        : {
            id: active.id,
            title: active.title,
            url: active.url,
            groupId: typeof active.groupId === "number" && active.groupId >= 0 ? active.groupId : null,
            blocked: false,
          };
    }
    return {
      connected: true,
      paused: Boolean(settings.paused),
      browser: await detectBrowserName(),
      extensionVersion: chrome.runtime.getManifest().version,
      allowEval: Boolean(settings.allowEval),
      autoGroupTabs: settings.autoGroupTabs !== false,
      defaultGroupTitle: settings.defaultGroupTitle || tabGroups.DEFAULT_GROUP_TITLE,
      defaultGroupColor: settings.defaultGroupColor || tabGroups.DEFAULT_GROUP_COLOR,
      showAgentCursor: settings.showAgentCursor !== false,
      cursorGlideMs: Number(settings.cursorGlideMs ?? 200),
      hideOverlayInScreenshots: settings.hideOverlayInScreenshots !== false,
      followAgent: Boolean(settings.followAgent),
      agentGroups: await tabGroups.listAgentGroups(),
      room: settings.room || "default",
      activeTab,
    };
  }

  if (action === "detach_debugger") {
    if (typeof params.tabId === "number") {
      const detached = await cdp.detachTab(params.tabId);
      if (await hasTrackedOverlay(params.tabId)) {
        await clearOverlayOnTab(params.tabId);
      }
      return { detached: detached ? 1 : 0 };
    }
    const count = await cdp.detachAll();
    await clearOverlayAllTabs();
    return { detached: count };
  }

  if (action === "clear_overlay") {
    if (typeof params.tabId === "number") {
      const tab = await resolveTab(params.tabId);
      assertUrlAllowed(tab.url);
      const cleared = await clearOverlayOnTab(tab.id);
      return { cleared: cleared ? 1 : 0 };
    }
    const cleared = await clearOverlayAllTabs();
    return { cleared };
  }

  if (settings.paused) {
    throw new Error("Automation is currently paused in the Antigravity Browser Bridge extension popup.");
  }

  switch (action) {
    case "list_tabs": {
      const [tabs, groups] = await Promise.all([
        chrome.tabs.query({}),
        tabGroups.listTabGroups(),
      ]);
      return {
        tabs: tabs.map((t) => {
          const blocked = isTabBlocked(t.url);
          return {
            id: t.id,
            windowId: t.windowId,
            index: t.index,
            groupId: typeof t.groupId === "number" && t.groupId >= 0 ? t.groupId : null,
            title: blocked ? "[blocked by denylist]" : t.title || "",
            url: blocked ? "[blocked by denylist]" : t.url || "",
            active: Boolean(t.active),
            pinned: Boolean(t.pinned),
            status: t.status || "",
            incognito: Boolean(t.incognito),
            ...(blocked ? { blocked: true } : {}),
          };
        }),
        groups,
      };
    }

    case "open_tab": {
      if (!params.url || !/^https?:\/\//i.test(params.url)) {
        throw new Error("open_tab requires an http:// or https:// url.");
      }
      assertUrlAllowed(params.url);
      const shouldActivate =
        typeof params.active === "boolean"
          ? params.active
          : Boolean(settings.followAgent);
      const tab = await chrome.tabs.create({
        url: params.url,
        active: shouldActivate,
      });
      // Register waiter right after tabs.create and before maybeAutoGroupTab so we never miss "complete"
      const waiter =
        params.waitForLoad === false
          ? null
          : prepareTabLoadWaiter(tab.id, { expectStart: false, targetUrl: params.url, signal });
      const groupResult = await maybeAutoGroupTab(tab, params);
      const finalTab = waiter ? await waiter.start() : tab;
      if (isTabBlocked(finalTab.url)) {
        return {
          id: finalTab.id,
          title: "[blocked by denylist]",
          url: "[blocked by denylist]",
          status: finalTab.status,
          blocked: true,
          group: groupResult,
          note: "Page redirected to a denylisted URL; further actions on this tab are blocked.",
        };
      }
      if (params.waitForLoad !== false && finalTab.status !== "loading") {
        let host = "";
        try {
          host = new URL(finalTab.url).hostname;
        } catch {
          host = "page";
        }
        await showOverlayOnTab(
          finalTab.id,
          {
            kind: "navigate",
            label: `Antigravity · Opened ${shortLabel(host, "page")}`,
            groupId: groupResult?.groupId ?? finalTab.groupId,
            groupColor: params.groupColor,
          },
          { tabActive: Boolean(finalTab.active), signal }
        );
      }
      return {
        id: finalTab.id,
        title: finalTab.title,
        url: finalTab.url,
        status: finalTab.status,
        group: groupResult,
      };
    }

    case "navigate": {
      if (!params.url || !/^https?:\/\//i.test(params.url)) {
        throw new Error("navigate requires an http:// or https:// url.");
      }
      assertUrlAllowed(params.url);
      const tab = await resolveTab(params.tabId);
      assertUrlAllowed(tab.url);
      await maybeFollowTab(tab);
      // Evaluate auto-group policy against the destination URL (not the old URL)
      const groupResult = await maybeAutoGroupTab({ ...tab, url: params.url }, params);

      const waiter =
        params.waitForLoad === false
          ? null
          : prepareTabLoadWaiter(tab.id, {
              expectStart: true,
              previousUrl: tab.url || "",
              targetUrl: params.url,
              signal,
            });

      try {
        await chrome.tabs.update(tab.id, { url: params.url });
      } catch (err) {
        waiter?.cancel();
        throw err;
      }

      const finalTab = waiter ? await waiter.start() : await chrome.tabs.get(tab.id);
      if (isTabBlocked(finalTab.url)) {
        return {
          id: finalTab.id,
          title: "[blocked by denylist]",
          url: "[blocked by denylist]",
          status: finalTab.status,
          blocked: true,
          group: groupResult,
          note: "Page redirected to a denylisted URL; further actions on this tab are blocked.",
        };
      }
      if (params.waitForLoad !== false && finalTab.status !== "loading") {
        let host = "";
        try {
          host = new URL(finalTab.url).hostname;
        } catch {
          host = "page";
        }
        await showOverlayOnTab(
          finalTab.id,
          {
            kind: "navigate",
            label: `Antigravity · Navigated to ${shortLabel(host, "page")}`,
            groupId: groupResult?.groupId ?? finalTab.groupId,
            groupColor: params.groupColor,
          },
          { tabActive: Boolean(finalTab.active), signal }
        );
      }
      return {
        id: finalTab.id,
        title: finalTab.title,
        url: finalTab.url,
        status: finalTab.status,
        group: groupResult,
      };
    }

    case "group_tabs": {
      let tabIds = Array.isArray(params.tabIds)
        ? params.tabIds.map(Number).filter((n) => Number.isInteger(n))
        : [];
      if (tabIds.length === 0 && typeof params.tabId === "number") {
        tabIds = [params.tabId];
      }
      if (tabIds.length === 0 && typeof params.groupId !== "number") {
        const active = await resolveTab();
        tabIds = [active.id];
      }
      const fetchedTabs = await Promise.all(tabIds.map((id) => chrome.tabs.get(id)));
      for (const t of fetchedTabs) {
        assertUrlAllowed(t.url);
      }
      return tabGroups.groupTabsExplicit({
        tabIds,
        tabs: fetchedTabs,
        groupId: typeof params.groupId === "number" ? params.groupId : undefined,
        title: params.title ?? params.groupTitle,
        color: params.color ?? params.groupColor,
        collapsed: typeof params.collapsed === "boolean" ? params.collapsed : undefined,
        defaultTitle: settings.defaultGroupTitle,
        defaultColor: settings.defaultGroupColor,
      });
    }

    case "ungroup_tabs": {
      let tabIds = Array.isArray(params.tabIds)
        ? params.tabIds.map(Number).filter((n) => Number.isInteger(n))
        : [];
      if (tabIds.length === 0 && typeof params.tabId === "number") {
        tabIds = [params.tabId];
      }
      for (const id of tabIds) {
        const t = await chrome.tabs.get(id);
        assertUrlAllowed(t.url);
      }
      return tabGroups.ungroupTabsExplicit({
        tabIds,
        agentOnly: params.agentOnly !== false,
      });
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
      if (await hasTrackedOverlay(params.tabId)) {
        await clearOverlayOnTab(params.tabId);
      }
      await cdp.detachTab(params.tabId);
      await chrome.tabs.remove(params.tabId);
      return { closed: params.tabId };
    }

    case "get_page_content": {
      const tab = await resolveTab(params.tabId);
      assertUrlAllowed(tab.url);
      await maybeFollowTab(tab);
      const groupResult = await maybeAutoGroupTab(tab, params);
      if (tab.status !== "loading") {
        await showOverlayOnTab(
          tab.id,
          {
            kind: "badge",
            label: "Antigravity · Inspecting page…",
            groupId: groupResult?.groupId ?? tab.groupId,
            groupColor: params.groupColor,
          },
          { tabActive: Boolean(tab.active), signal }
        );
      }
      try {
        const snap = await execPageTool(
          tab.id,
          pageSnapshot,
          [
            {
              maxTextChars: params.maxTextChars,
              includeLinks: params.includeLinks,
              includeInteractive: params.includeInteractive,
            },
          ],
          {
            timeoutMs: SNAPSHOT_EXEC_TIMEOUT_MS,
            injectImmediately: tab.status === "loading",
            signal,
          }
        );
        if (snap && Array.isArray(snap.crossOriginFrames)) {
          const allowedFrames = snap.crossOriginFrames.filter((f) => f?.src && !isTabBlocked(f.src));
          if (allowedFrames.length > 0) snap.crossOriginFrames = allowedFrames;
          else delete snap.crossOriginFrames;
        }
        return snap;
      } catch (err) {
        if (tab.status === "loading" && /Timed out/i.test(String(err?.message || err))) {
          throw new Error(
            `Tab ${tab.id} is still loading and did not respond within ${SNAPSHOT_EXEC_TIMEOUT_MS}ms. Retry once loaded or navigate again.`
          );
        }
        throw err;
      }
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
      const hideOverlay = settings.hideOverlayInScreenshots !== false;
      let didHideOverlay = false;
      let shot;

      if (hideOverlay && (await hasTrackedOverlay(tab.id))) {
        didHideOverlay = await setOverlayHiddenOnTab(tab.id, true);
      }
      try {
        throwIfAborted(signal);
        if (params.fullPage) {
          shot = await captureScreenshotBounded(tab.id, { fullPage: true, format, quality }, signal);
        } else if (tab.active) {
          // Fast path via captureVisibleTab if tab is active (no debugger banner needed)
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
            shot = await captureScreenshotBounded(tab.id, { fullPage: false, format, quality }, signal);
          }
        } else {
          shot = await captureScreenshotBounded(tab.id, { fullPage: false, format, quality }, signal);
        }
      } finally {
        if (didHideOverlay) {
          await setOverlayHiddenOnTab(tab.id, false);
        }
      }

      if (shot.data.length > INLINE_SCREENSHOT_LIMIT) {
        const bytes = base64ToBytes(shot.data);
        const uploaded = await uploadBlobBytes(
          bytes,
          shot.mimeType,
          `screenshot.${format === "png" ? "png" : "jpg"}`,
          signal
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
      await maybeFollowTab(tab);
      const groupResult = await maybeAutoGroupTab(tab, params);
      let x = params.x;
      let y = params.y;
      let targetMeta = null;

      if (typeof x !== "number" || typeof y !== "number") {
        targetMeta = await execPageTool(
          tab.id,
          pageResolveTarget,
          [{ ref: params.ref, selector: params.selector, text: params.text }],
          { timeoutMs: SNAPSHOT_EXEC_TIMEOUT_MS, signal }
        );
        if (!targetMeta?.found) {
          throw new Error(targetMeta?.error || "Click target not found.");
        }
        x = targetMeta.x;
        y = targetMeta.y;
      }

      const clickLabel = shortLabel(
        targetMeta?.text || params.text || params.ref || params.selector,
        `(${Math.round(x)}, ${Math.round(y)})`
      );
      await showOverlayOnTab(
        tab.id,
        {
          kind: "move_and_click",
          label: `Antigravity · Clicking "${clickLabel}"`,
          x,
          y,
          rect: targetMeta?.rect || null,
          button: params.button || "left",
          clickCount: params.clickCount || 1,
          groupId: groupResult?.groupId ?? tab.groupId,
          groupColor: params.groupColor,
        },
        { waitForGlide: true, tabActive: Boolean(tab.active), signal }
      );

      throwIfAborted(signal);
      await cdp.clickAt(tab.id, x, y, params.button || "left", params.clickCount || 1);
      return { clicked: true, x, y, target: targetMeta, url: tab.url };
    }

    case "type_text": {
      const tab = await resolveTab(params.tabId);
      assertUrlAllowed(tab.url);
      await maybeFollowTab(tab);
      const groupResult = await maybeAutoGroupTab(tab, params);
      const overlayGroupId = groupResult?.groupId ?? tab.groupId;
      let targetMeta = null;
      const tabActive = Boolean(tab.active);
      if (params.ref || params.selector) {
        targetMeta = await execPageTool(
          tab.id,
          pageResolveTarget,
          [{ ref: params.ref, selector: params.selector }],
          { timeoutMs: SNAPSHOT_EXEC_TIMEOUT_MS, signal }
        );
        if (!targetMeta?.found) {
          throw new Error(targetMeta?.error || "Type target not found.");
        }
        const fieldLabel = shortLabel(targetMeta.text || params.ref || params.selector, "input");
        await showOverlayOnTab(
          tab.id,
          {
            kind: "move_and_click",
            label: `Antigravity · Typing into "${fieldLabel}"`,
            x: targetMeta.x,
            y: targetMeta.y,
            rect: targetMeta.rect || null,
            groupId: overlayGroupId,
            groupColor: params.groupColor,
          },
          { waitForGlide: true, tabActive, signal }
        );
        throwIfAborted(signal);
        await cdp.clickAt(tab.id, targetMeta.x, targetMeta.y, "left", 1);
      } else {
        await showOverlayOnTab(
          tab.id,
          {
            kind: "type",
            label: "Antigravity · Typing text…",
            groupId: overlayGroupId,
            groupColor: params.groupColor,
          },
          { tabActive, signal }
        );
      }

      if (params.clear) {
        let safeToClear = true;
        if (params.ref || params.selector) {
          await sleep(20, signal);
          const checkEditable = () => {
            const ae = document.activeElement;
            if (!ae) return false;
            return Boolean(
              ae.isContentEditable ||
                ae.tagName === "INPUT" ||
                ae.tagName === "TEXTAREA" ||
                ae.tagName === "SELECT"
            );
          };
          safeToClear = await execInTab(tab.id, checkEditable, [], {
            timeoutMs: 3000,
            injectImmediately: true,
            signal,
          }).catch(() => false);
          if (!safeToClear) {
            await execPageTool(
              tab.id,
              pageResolveTarget,
              [{ ref: params.ref, selector: params.selector, ensureFocus: true }],
              { timeoutMs: 3000, injectImmediately: true, signal }
            ).catch(() => {});
            safeToClear = await execInTab(tab.id, checkEditable, [], {
              timeoutMs: 3000,
              injectImmediately: true,
              signal,
            }).catch(() => false);
          }
        }
        if (safeToClear) {
          const isMac = (navigator.userAgentData?.platform || navigator.platform || "")
            .toLowerCase()
            .includes("mac");
          await cdp.pressKey(tab.id, isMac ? "Meta+a" : "Control+a");
          await cdp.pressKey(tab.id, "Backspace");
        }
      }

      throwIfAborted(signal);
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
      await maybeFollowTab(tab);
      const groupResult = await maybeAutoGroupTab(tab, params);
      await showOverlayOnTab(
        tab.id,
        {
          kind: "badge",
          label: `Antigravity · Pressing ${shortLabel(params.key, "key")}`,
          groupId: groupResult?.groupId ?? tab.groupId,
          groupColor: params.groupColor,
        },
        { tabActive: Boolean(tab.active), signal }
      );
      throwIfAborted(signal);
      await cdp.pressKey(tab.id, params.key);
      return { pressed: params.key };
    }

    case "select_option": {
      const tab = await resolveTab(params.tabId);
      assertUrlAllowed(tab.url);
      await maybeFollowTab(tab);
      const groupResult = await maybeAutoGroupTab(tab, params);
      const res = await execPageTool(
        tab.id,
        pageSelectOption,
        [{ ref: params.ref, selector: params.selector, value: params.value }],
        { timeoutMs: SNAPSHOT_EXEC_TIMEOUT_MS, signal }
      );
      if (!res?.ok) throw new Error(res?.error || "Failed to select option.");
      await showOverlayOnTab(
        tab.id,
        {
          kind: "select",
          label: `Antigravity · Selected "${shortLabel(res.selectedText || params.value, "option")}"`,
          x: res.x,
          y: res.y,
          rect: res.rect || null,
          groupId: groupResult?.groupId ?? tab.groupId,
          groupColor: params.groupColor,
        },
        { tabActive: Boolean(tab.active), signal }
      );
      return res;
    }

    case "fill_form": {
      const tab = await resolveTab(params.tabId);
      assertUrlAllowed(tab.url);
      if (!Array.isArray(params.fields)) throw new Error("fill_form requires fields array.");
      await maybeFollowTab(tab);
      const groupResult = await maybeAutoGroupTab(tab, params);
      const overlayGroupId = groupResult?.groupId ?? tab.groupId;
      const tabActive = Boolean(tab.active);
      await showOverlayOnTab(
        tab.id,
        {
          kind: "fill",
          label: `Antigravity · Filling ${params.fields.length} form field${params.fields.length === 1 ? "" : "s"}…`,
          groupId: overlayGroupId,
          groupColor: params.groupColor,
        },
        { tabActive, signal }
      );
      const results = await execPageTool(tab.id, pageFillForm, [params.fields], {
        timeoutMs: SNAPSHOT_EXEC_TIMEOUT_MS,
        signal,
      });
      const lastRect = [...results].reverse().find((r) => r?.ok && r.rect)?.rect || null;
      if (lastRect) {
        await showOverlayOnTab(
          tab.id,
          {
            kind: "fill",
            label: `Antigravity · Filled ${results.filter((r) => r?.ok).length}/${results.length} fields`,
            x: Math.round(lastRect.left + lastRect.width / 2),
            y: Math.round(lastRect.top + lastRect.height / 2),
            rect: lastRect,
            groupId: overlayGroupId,
            groupColor: params.groupColor,
          },
          { tabActive, signal }
        );
      }

      let submitted = false;
      if (params.submitRef || params.submitSelector) {
        throwIfAborted(signal);
        const targetMeta = await execPageTool(
          tab.id,
          pageResolveTarget,
          [{ ref: params.submitRef, selector: params.submitSelector }],
          { timeoutMs: SNAPSHOT_EXEC_TIMEOUT_MS, signal }
        );
        if (!targetMeta?.found) {
          throw new Error(`Fields filled, but submit button not found: ${targetMeta?.error}`);
        }
        const subLabel = shortLabel(targetMeta.text || params.submitRef || params.submitSelector, "Submit");
        await showOverlayOnTab(
          tab.id,
          {
            kind: "move_and_click",
            label: `Antigravity · Submitting ("${subLabel}")`,
            x: targetMeta.x,
            y: targetMeta.y,
            rect: targetMeta.rect || null,
            groupId: overlayGroupId,
            groupColor: params.groupColor,
          },
          { waitForGlide: true, tabActive, signal }
        );
        throwIfAborted(signal);
        await cdp.clickAt(tab.id, targetMeta.x, targetMeta.y, "left", 1);
        submitted = true;
      }
      return { results, submitted };
    }

    case "scroll": {
      const tab = await resolveTab(params.tabId);
      assertUrlAllowed(tab.url);
      await maybeFollowTab(tab);
      const groupResult = await maybeAutoGroupTab(tab, params);
      const res = await execPageTool(tab.id, pageScroll, [params], {
        timeoutMs: SNAPSHOT_EXEC_TIMEOUT_MS,
        signal,
      });
      if (!res?.ok) throw new Error(res?.error || "Scroll failed.");
      const scrollDesc = params.ref || params.selector
        ? `to ${shortLabel(params.ref || params.selector, "target")}`
        : params.direction || "down";
      await showOverlayOnTab(
        tab.id,
        {
          kind: "scroll",
          label: `Antigravity · Scrolled ${scrollDesc}`,
          ...(res.rect
            ? {
                x: Math.round(res.rect.left + res.rect.width / 2),
                y: Math.round(res.rect.top + res.rect.height / 2),
                rect: res.rect,
              }
            : {}),
          groupId: groupResult?.groupId ?? tab.groupId,
          groupColor: params.groupColor,
        },
        { tabActive: Boolean(tab.active), signal }
      );
      return res;
    }

    case "wait_for": {
      const tab = await resolveTab(params.tabId);
      assertUrlAllowed(tab.url);
      await maybeFollowTab(tab);
      const groupResult = await maybeAutoGroupTab(tab, params);
      await showOverlayOnTab(
        tab.id,
        {
          kind: "wait",
          label: `Antigravity · Waiting for ${shortLabel(params.text || params.selector || params.urlIncludes, "page")}…`,
          groupId: groupResult?.groupId ?? tab.groupId,
          groupColor: params.groupColor,
        },
        { tabActive: Boolean(tab.active), signal }
      );
      const timeoutMs = Math.min(Math.max(Number(params.timeoutMs) || 15000, 500), 60000);
      const deadline = Date.now() + timeoutMs;

      let blockedError = null;
      const onWaitTabUpdated = (updatedId, changeInfo) => {
        if (updatedId !== tab.id || !changeInfo?.url) return;
        const blockedBy = findBlockingRule(changeInfo.url, settings.denylist);
        if (blockedBy) {
          blockedError = new Error(
            `Blocked by extension denylist rule "${blockedBy}" for URL: ${changeInfo.url}`
          );
        }
      };
      chrome.tabs.onUpdated.addListener(onWaitTabUpdated);
      try {
        while (Date.now() < deadline) {
          throwIfAborted(signal);
          if (blockedError) throw blockedError;
          const current = await chrome.tabs.get(tab.id).catch(() => null);
          if (!current) {
            throw new Error("Target tab was closed while waiting.");
          }
          // Re-check denylist before every slice in case the tab redirected to a blocked domain
          assertUrlAllowed(current.url);
          const remaining = deadline - Date.now();
          if (remaining <= 0) break;
          const sliceMs = Math.min(3000, Math.max(200, remaining));
          const check = await execPageTool(
            tab.id,
            pageWaitForCondition,
            [
              {
                selector: params.selector,
                text: params.text,
                urlIncludes: params.urlIncludes,
                sliceMs,
              },
            ],
            { timeoutMs: sliceMs + 2000, injectImmediately: true, signal }
          ).catch(async (err) => {
            if (signal?.aborted) throw err;
            await sleep(250, signal);
            return { matched: false, url: current.url };
          });
          throwIfAborted(signal);
          if (blockedError) throw blockedError;
          if (check?.error) {
            throw new Error(check.error);
          }
          if (check?.matched) {
            return { matched: true, ...check };
          }
        }
      } finally {
        chrome.tabs.onUpdated.removeListener(onWaitTabUpdated);
      }
      throw new Error(`Timed out after ${timeoutMs}ms waiting for condition.`);
    }

    case "fetch_pdf": {
      const needsTab =
        typeof params.tabId === "number" ||
        !params.url ||
        String(params.url).startsWith("blob:") ||
        DATA_PDF_RE.test(String(params.url));
      const tab = needsTab ? await resolveTab(params.tabId) : null;
      let groupResult = null;
      if (tab) {
        assertUrlAllowed(tab.url, { allowPdfViewer: true });
        groupResult = await maybeAutoGroupTab(tab, params);
      }
      const overlayGroupId = groupResult?.groupId ?? tab?.groupId;
      const showPdfPill = async (label) => {
        if (!tab) return;
        await showOverlayOnTab(
          tab.id,
          {
            kind: "badge",
            label,
            groupId: overlayGroupId,
            groupColor: params.groupColor,
          },
          { tabActive: Boolean(tab.active), signal }
        );
      };
      const maxBytes = Math.min(Math.max(Number(params.maxBytes) || 26214400, 1024), 29 * 1024 * 1024);

      let targetUrl = params.url || (tab ? extractViewerPdfUrl(tab.url) : "");
      if (!targetUrl) {
        throw new Error("Could not determine PDF URL from this tab. Pass an explicit url parameter.");
      }

      // Restrict allowed schemes (file:// is additionally blocked by DEFAULT_DENYLIST unless explicitly removed)
      if (!/^(https?:\/\/|file:\/\/|blob:)/i.test(targetUrl) && !DATA_PDF_RE.test(targetUrl)) {
        throw new Error(
          "fetch_pdf only supports http://, https://, blob:, data:application/pdf;base64, or explicitly allowed file:// PDF URLs."
        );
      }

      // If current page is an HTML wrapper containing an embedded PDF, discover it with the lightweight probe
      if (
        tab &&
        !params.url &&
        !targetUrl.toLowerCase().includes(".pdf") &&
        /^https?:\/\//i.test(targetUrl)
      ) {
        assertUrlAllowed(targetUrl);
        const embeds = await execPageTool(tab.id, pageFindPdfEmbeds, [], {
          timeoutMs: 5000,
          signal,
        }).catch(() => []);
        if (Array.isArray(embeds) && embeds.length > 0) {
          targetUrl = embeds[0];
        }
      }

      if (DATA_PDF_RE.test(targetUrl)) {
        if (tab) assertUrlAllowed(tab.url);
        const commaIdx = targetUrl.indexOf(",");
        const b64 = targetUrl.slice(commaIdx + 1).replace(/\s+/g, "");
        const estimatedBytes = Math.floor((b64.length * 3) / 4);
        if (estimatedBytes > maxBytes) {
          throw new Error(
            `Embedded data: PDF is ~${estimatedBytes} bytes, exceeding maxBytes (${maxBytes}).`
          );
        }
        let headBytes;
        try {
          headBytes = base64ToBytes(b64.slice(0, 8));
        } catch {
          throw new Error("Embedded data: resource is not valid base64 PDF data.");
        }
        if (!hasPdfMagicBytes(headBytes)) {
          throw new Error("Embedded data: resource is not a valid PDF (missing %PDF header).");
        }
        await showPdfPill("Antigravity · Fetching PDF…");
        let bytes;
        try {
          bytes = base64ToBytes(b64);
        } catch {
          throw new Error("Embedded data: resource is not valid base64 PDF data.");
        }
        if (bytes.byteLength > maxBytes) {
          throw new Error(
            `Embedded data: PDF is ${bytes.byteLength} bytes, exceeding maxBytes (${maxBytes}).`
          );
        }
        if (!hasPdfMagicBytes(bytes)) {
          throw new Error("Embedded data: resource is not a valid PDF (missing %PDF header).");
        }
        const uploaded = await uploadBlobBytes(
          bytes,
          "application/pdf",
          guessFilename(tab?.url || "embedded.pdf", "application/pdf"),
          signal
        );
        const mb = (uploaded.sizeBytes / (1024 * 1024)).toFixed(1);
        await showPdfPill(`Antigravity · Uploaded PDF (${mb} MB)`);
        return { ...uploaded, sourceUrl: "data:application/pdf;base64,...", isPdf: true };
      }

      if (targetUrl.startsWith("blob:")) {
        if (!tab) throw new Error("blob: PDF requires an open browser tab context.");
        assertUrlAllowed(tab.url);
        await showPdfPill("Antigravity · Fetching PDF…");
        const opened = await execInTab(tab.id, pageOpenBlobPdf, [targetUrl, maxBytes], {
          timeoutMs: PDF_FETCH_TIMEOUT_MS,
          injectImmediately: true,
          signal,
        });
        if (!opened?.ok) throw new Error(opened?.error || "Failed to fetch blob PDF from page.");
        try {
          const uploaded = await uploadBlobFromPage(
            tab.id,
            opened.handleId,
            opened.sizeBytes,
            "application/pdf",
            guessFilename(tab.url || "blob.pdf", "application/pdf"),
            signal
          );
          const mb = (uploaded.sizeBytes / (1024 * 1024)).toFixed(1);
          await showPdfPill(`Antigravity · Uploaded PDF (${mb} MB)`);
          return { ...uploaded, sourceUrl: targetUrl, isPdf: true };
        } finally {
          await execInTab(tab.id, pageCloseBlob, [opened.handleId], {
            timeoutMs: 3000,
            injectImmediately: true,
          }).catch(() => {});
        }
      }

      assertUrlAllowed(targetUrl);
      if (/^file:\/\//i.test(targetUrl) && !targetUrl.toLowerCase().split(/[?#]/)[0].endsWith(".pdf")) {
        throw new Error("Local file:// fetch_pdf requests must end with .pdf.");
      }

      await showPdfPill("Antigravity · Fetching PDF…");
      let fetched;
      try {
        fetched = await fetch(targetUrl, {
          credentials: "include",
          signal: makeTimeoutSignal(PDF_FETCH_TIMEOUT_MS, signal),
        });
      } catch (err) {
        if (signal?.aborted) throw err;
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
      const uploaded = await uploadBlobBytes(bytes, "application/pdf", filename, signal);
      const mb = (uploaded.sizeBytes / (1024 * 1024)).toFixed(1);
      await showPdfPill(`Antigravity · Uploaded PDF (${mb} MB)`);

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
      await maybeAutoGroupTab(tab, params);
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
        await connect({ force: true });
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
        if (typeof msg.autoGroupTabs === "boolean") patch.autoGroupTabs = msg.autoGroupTabs;
        if (typeof msg.defaultGroupTitle === "string") {
          patch.defaultGroupTitle = tabGroups.normalizeGroupTitle(msg.defaultGroupTitle);
        }
        if (typeof msg.defaultGroupColor === "string") {
          patch.defaultGroupColor = tabGroups.normalizeGroupColor(msg.defaultGroupColor);
        }
        if (typeof msg.showAgentCursor === "boolean") patch.showAgentCursor = msg.showAgentCursor;
        if (typeof msg.hideOverlayInScreenshots === "boolean") {
          patch.hideOverlayInScreenshots = msg.hideOverlayInScreenshots;
        }
        if (typeof msg.cursorGlideMs === "number" && Number.isFinite(msg.cursorGlideMs)) {
          patch.cursorGlideMs = Math.min(Math.max(Math.round(msg.cursorGlideMs), 0), 400);
        }
        if (typeof msg.followAgent === "boolean") patch.followAgent = msg.followAgent;
        await saveSettings(patch);
        if (patch.showAgentCursor === false) {
          await clearOverlayAllTabs();
        }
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

      case "toggle_follow_agent":
        await saveSettings({ followAgent: !settings.followAgent });
        broadcastState();
        return getPublicState();

      case "detach_all": {
        const count = await cdp.detachAll();
        const cleared = await clearOverlayAllTabs();
        return { detached: count, clearedOverlays: cleared };
      }

      case "clear_overlay_all": {
        const cleared = await clearOverlayAllTabs();
        return { cleared };
      }

      case "ungroup_agent_tabs": {
        return tabGroups.ungroupTabsExplicit({ agentOnly: true });
      }

      case "clear_log":
        if (logPersistTimer) {
          clearTimeout(logPersistTimer);
          logPersistTimer = null;
        }
        await saveSettings({ log: [] });
        return getPublicState();

      case "test_health": {
        const url = normalizeRelayUrl(msg.relayUrl || settings.relayUrl);
        if (!/^https?:\/\//i.test(url)) {
          return {
            ok: false,
            status: 0,
            error: "Relay URL must start with https:// (or http:// for localhost).",
          };
        }
        const token = String(msg.token ?? settings.token).trim();
        const room = encodeURIComponent(String(msg.room || settings.room || "default").trim() || "default");
        try {
          const res = await fetch(`${url}/api/status?room=${room}`, {
            headers: { Authorization: `Bearer ${token}` },
            signal: makeTimeoutSignal(HEALTH_TEST_TIMEOUT_MS),
          });
          const body = await res.json().catch(() => ({}));
          return { ok: res.ok, status: res.status, body };
        } catch (err) {
          const isTimeout =
            err?.name === "TimeoutError" ||
            err?.name === "AbortError" ||
            /timeout|aborted/i.test(String(err?.message || err));
          return {
            ok: false,
            status: 0,
            error: isTimeout
              ? "Relay did not respond within 8 seconds."
              : String(err?.message || err),
          };
        }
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
      await clearOverlayOnTab(tabId);
    }
    return;
  }

  if (alarm.name === "ag-reconnect") {
    if (settings.enabled && !intentionalClose) {
      connect().catch(() => {});
    }
    return;
  }

  if (alarm.name !== "ag-keepalive") return;
  if (!settings.enabled) return;

  const now = Date.now();
  if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
    connect().catch(() => {});
  } else if (ws.readyState === WebSocket.CONNECTING) {
    if (connectingAt > 0 && now - connectingAt > CONNECT_TIMEOUT_MS) {
      forceReconnect("Keepalive detected stalled handshake — reconnecting...");
    }
  } else if (ws.readyState === WebSocket.OPEN) {
    if (!wsAuthenticated && authSentAt > 0 && now - authSentAt > AUTH_TIMEOUT_MS) {
      forceReconnect("Keepalive detected stalled auth — reconnecting...");
    } else if (lastPongAt > 0 && now - lastPongAt > PONG_STALE_MS) {
      forceReconnect("Keepalive alarm detected stalled socket — reconnecting...");
    } else if (wsAuthenticated && now - lastPingSentAt >= PING_INTERVAL_MS) {
      sendPingNow(ws);
    }
  }
});

// Network wake-up recovery
if (typeof self !== "undefined" && typeof self.addEventListener === "function") {
  self.addEventListener("online", () => {
    ensureInit()
      .then(() => {
        if (!settings.enabled || intentionalClose) return;
        reconnectAttempt = 0;
        if (!ws || ws.readyState !== WebSocket.OPEN || !wsAuthenticated) {
          forceReconnect("Network restored — reconnecting...");
        } else {
          sendPingNow(ws);
        }
      })
      .catch(() => {});
  });
}

function ensureInit() {
  if (!initPromise) {
    initPromise = (async () => {
      await loadSettings();
      const existingKeepalive =
        typeof chrome.alarms.get === "function"
          ? await chrome.alarms.get("ag-keepalive").catch(() => null)
          : null;
      if (!existingKeepalive) {
        await chrome.alarms.create("ag-keepalive", { periodInMinutes: 0.5 });
      }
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
