// Chrome DevTools Protocol helper using chrome.debugger for trusted mouse/keyboard actions and full-page screenshots.
// Tracks attached tabs in chrome.storage.session and uses chrome.alarms so auto-detach & manual detach survive MV3 service worker restarts.

const SESSION_KEY = "ag_attached_tabs";
const DETACH_ALARM_PREFIX = "ag-detach-";
const ALARM_DEBOUNCE_MS = 10_000;

const attachedTabs = new Set();
const lastAlarmScheduledAt = new Map();
let autoDetachMinutes = 2;
let sessionLoadPromise = null;

async function persistAttachedTabs() {
  try {
    if (chrome.storage?.session) {
      await chrome.storage.session.set({ [SESSION_KEY]: Array.from(attachedTabs) });
    }
  } catch {
    // ignore storage errors
  }
}

function ensureSessionLoaded() {
  if (!sessionLoadPromise) {
    sessionLoadPromise = (async () => {
      try {
        if (chrome.storage?.session) {
          const data = await chrome.storage.session.get(SESSION_KEY);
          const ids = Array.isArray(data?.[SESSION_KEY]) ? data[SESSION_KEY] : [];
          for (const id of ids) {
            if (typeof id === "number") attachedTabs.add(id);
          }
        }
      } catch {
        sessionLoadPromise = null; // allow retry on transient error
      }
    })();
  }
  return sessionLoadPromise;
}

function clearDetachAlarm(tabId) {
  lastAlarmScheduledAt.delete(tabId);
  try {
    chrome.alarms.clear(`${DETACH_ALARM_PREFIX}${tabId}`);
  } catch {
    // ignore
  }
}

function scheduleDetach(tabId, { force = false } = {}) {
  if (autoDetachMinutes <= 0) {
    clearDetachAlarm(tabId);
    return;
  }
  const now = Date.now();
  const prev = lastAlarmScheduledAt.get(tabId) || 0;
  if (!force && now - prev < ALARM_DEBOUNCE_MS) return;

  lastAlarmScheduledAt.set(tabId, now);
  try {
    // chrome.alarms.create with the same name atomically replaces any existing alarm
    chrome.alarms.create(`${DETACH_ALARM_PREFIX}${tabId}`, {
      delayInMinutes: Math.max(autoDetachMinutes, 0.5),
    });
  } catch {
    // ignore
  }
}

async function handleTabDetachedOrRemoved(tabId) {
  await ensureSessionLoaded();
  if (!attachedTabs.delete(tabId)) return; // unrelated tab -> zero alarm/storage writes
  clearDetachAlarm(tabId);
  await persistAttachedTabs();
}

if (typeof chrome !== "undefined" && chrome.debugger?.onDetach) {
  chrome.debugger.onDetach.addListener((source) => {
    if (typeof source?.tabId === "number") {
      handleTabDetachedOrRemoved(source.tabId).catch(() => {});
    }
  });
}

if (typeof chrome !== "undefined" && chrome.tabs?.onRemoved) {
  chrome.tabs.onRemoved.addListener((tabId) => {
    handleTabDetachedOrRemoved(tabId).catch(() => {});
  });
}

export function isDetachAlarm(alarmName) {
  return typeof alarmName === "string" && alarmName.startsWith(DETACH_ALARM_PREFIX);
}

export function getTabIdFromDetachAlarm(alarmName) {
  if (!isDetachAlarm(alarmName)) return null;
  const id = Number(alarmName.slice(DETACH_ALARM_PREFIX.length));
  return Number.isInteger(id) ? id : null;
}

export function setAutoDetachMinutes(minutes) {
  const m = Number(minutes);
  const next = Number.isFinite(m) && m > 0 ? m : 0;
  if (next !== autoDetachMinutes) {
    autoDetachMinutes = next;
    lastAlarmScheduledAt.clear();
  }
}

export async function ensureAttached(tabId) {
  await ensureSessionLoaded();
  if (attachedTabs.has(tabId)) {
    scheduleDetach(tabId);
    return;
  }
  try {
    await chrome.debugger.attach({ tabId }, "1.3");
  } catch (err) {
    const lower = String(err?.message || err).toLowerCase();
    if (!lower.includes("already attached")) {
      throw err;
    }
    // Verify whether WE own the attachment (e.g., across SW restart) vs user DevTools
    try {
      await chrome.debugger.sendCommand({ tabId }, "Schema.getDomains");
    } catch {
      throw new Error(
        `Cannot attach debugger to tab ${tabId}: another debugger (such as DevTools) is already attached. Close DevTools on this tab and try again.`
      );
    }
  }
  attachedTabs.add(tabId);
  await persistAttachedTabs();
  scheduleDetach(tabId, { force: true });
}

export async function detachTab(tabId) {
  await ensureSessionLoaded();
  clearDetachAlarm(tabId);
  const wasTracked = attachedTabs.delete(tabId);
  if (wasTracked) {
    await persistAttachedTabs();
  }
  try {
    await chrome.debugger.detach({ tabId });
    return true;
  } catch {
    return wasTracked;
  }
}

export async function detachAll() {
  await ensureSessionLoaded();
  const ids = new Set(attachedTabs);

  // Also check debugger targets in case session storage missed an attached tab
  try {
    const targets = await chrome.debugger.getTargets();
    for (const t of targets || []) {
      if (t.attached && typeof t.tabId === "number") {
        ids.add(t.tabId);
      }
    }
  } catch {
    // ignore
  }

  let detached = 0;
  let dirty = false;
  for (const id of ids) {
    clearDetachAlarm(id);
    if (attachedTabs.delete(id)) dirty = true;
    try {
      await chrome.debugger.detach({ tabId: id });
      detached++;
    } catch {
      // Not attached by this extension or tab closed
    }
  }
  if (dirty) {
    await persistAttachedTabs();
  }
  return detached;
}

export async function sendCommand(tabId, method, params = {}) {
  await ensureAttached(tabId);
  try {
    const res = await chrome.debugger.sendCommand({ tabId }, method, params);
    scheduleDetach(tabId);
    return res;
  } catch (err) {
    const lower = String(err?.message || err).toLowerCase();
    if (lower.includes("not attached") || lower.includes("detached")) {
      attachedTabs.delete(tabId);
      await persistAttachedTabs();
      try {
        await chrome.debugger.attach({ tabId }, "1.3");
      } catch (reattachErr) {
        const rl = String(reattachErr?.message || reattachErr).toLowerCase();
        if (rl.includes("already attached")) {
          throw new Error(
            `Cannot re-attach debugger to tab ${tabId}: another debugger (such as DevTools) is attached. Close DevTools on this tab and try again.`
          );
        }
        throw reattachErr;
      }
      attachedTabs.add(tabId);
      await persistAttachedTabs();
      scheduleDetach(tabId, { force: true });
      return chrome.debugger.sendCommand({ tabId }, method, params);
    }
    throw err;
  }
}

export async function clickAt(tabId, x, y, button = "left", clickCount = 1) {
  const btn = ["left", "right", "middle"].includes(button) ? button : "left";
  const count = Math.min(Math.max(Number(clickCount) || 1, 1), 3);

  await sendCommand(tabId, "Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x,
    y,
    button: "none",
  });

  for (let i = 1; i <= count; i++) {
    await sendCommand(tabId, "Input.dispatchMouseEvent", {
      type: "mousePressed",
      x,
      y,
      button: btn,
      clickCount: i,
    });
    await sendCommand(tabId, "Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x,
      y,
      button: btn,
      clickCount: i,
    });
  }
}

export async function insertText(tabId, text) {
  await sendCommand(tabId, "Input.insertText", { text: String(text) });
}

const KEY_DEFS = {
  Enter: { key: "Enter", code: "Enter", keyCode: 13, text: "\r" },
  Tab: { key: "Tab", code: "Tab", keyCode: 9 },
  Escape: { key: "Escape", code: "Escape", keyCode: 27 },
  Esc: { key: "Escape", code: "Escape", keyCode: 27 },
  Backspace: { key: "Backspace", code: "Backspace", keyCode: 8 },
  Delete: { key: "Delete", code: "Delete", keyCode: 46 },
  Space: { key: " ", code: "Space", keyCode: 32, text: " " },
  " ": { key: " ", code: "Space", keyCode: 32, text: " " },
  ArrowUp: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  ArrowDown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  ArrowRight: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
  Home: { key: "Home", code: "Home", keyCode: 36 },
  End: { key: "End", code: "End", keyCode: 35 },
  PageUp: { key: "PageUp", code: "PageUp", keyCode: 33 },
  PageDown: { key: "PageDown", code: "PageDown", keyCode: 34 },
};

const MOD_BITS = {
  alt: 1,
  ctrl: 2,
  control: 2,
  meta: 4,
  cmd: 4,
  command: 4,
  shift: 8,
};

export async function pressKey(tabId, combo) {
  const parts = String(combo)
    .split("+")
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) throw new Error("Empty key combo");

  let modifiers = 0;
  const mainKeyRaw = parts[parts.length - 1];
  for (let i = 0; i < parts.length - 1; i++) {
    const bit = MOD_BITS[parts[i].toLowerCase()];
    if (bit) modifiers |= bit;
  }

  let def = KEY_DEFS[mainKeyRaw];
  if (!def && mainKeyRaw.length === 1) {
    const upper = mainKeyRaw.toUpperCase();
    const isLetter = upper >= "A" && upper <= "Z";
    const isDigit = upper >= "0" && upper <= "9";
    def = {
      key: mainKeyRaw,
      code: isLetter ? `Key${upper}` : isDigit ? `Digit${upper}` : undefined,
      keyCode: upper.charCodeAt(0),
      text: modifiers & 6 ? undefined : mainKeyRaw,
    };
  }
  if (!def) {
    def = { key: mainKeyRaw, code: mainKeyRaw, keyCode: 0 };
  }

  await sendCommand(tabId, "Input.dispatchKeyEvent", {
    type: def.text ? "keyDown" : "rawKeyDown",
    key: def.key,
    code: def.code,
    windowsVirtualKeyCode: def.keyCode,
    nativeVirtualKeyCode: def.keyCode,
    modifiers,
    ...(def.text ? { text: def.text, unmodifiedText: def.text } : {}),
  });

  await sendCommand(tabId, "Input.dispatchKeyEvent", {
    type: "keyUp",
    key: def.key,
    code: def.code,
    windowsVirtualKeyCode: def.keyCode,
    nativeVirtualKeyCode: def.keyCode,
    modifiers,
  });
}

export async function captureScreenshot(tabId, { fullPage = false, format = "jpeg", quality = 75 } = {}) {
  const imgFormat = format === "png" ? "png" : "jpeg";
  const q = Math.min(Math.max(Math.round(Number(quality) || 75), 20), 95);

  const params = {
    format: imgFormat,
    ...(imgFormat === "jpeg" ? { quality: q } : {}),
  };

  if (fullPage) {
    const metrics = await sendCommand(tabId, "Page.getLayoutMetrics");
    const width = Math.ceil(metrics?.contentSize?.width || 1280);
    const rawHeight = Math.ceil(metrics?.contentSize?.height || 800);
    const height = Math.min(Math.max(rawHeight, 200), 12000);
    params.captureBeyondViewport = true;
    params.clip = { x: 0, y: 0, width: Math.min(width, 2560), height, scale: 1 };
  }

  const res = await sendCommand(tabId, "Page.captureScreenshot", params);
  return {
    data: res.data,
    mimeType: imgFormat === "png" ? "image/png" : "image/jpeg",
    fullPage: Boolean(fullPage),
  };
}

export async function evalInPage(tabId, code) {
  const wrapped = `(async () => { ${code.includes("return ") ? code : `return (${code});`} })()`;
  const res = await sendCommand(tabId, "Runtime.evaluate", {
    expression: wrapped,
    awaitPromise: true,
    returnByValue: true,
  });
  if (res?.exceptionDetails) {
    const text =
      res.exceptionDetails.exception?.description ||
      res.exceptionDetails.text ||
      "JavaScript evaluation failed";
    throw new Error(text);
  }
  return res?.result?.value;
}
