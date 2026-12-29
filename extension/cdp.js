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
  const myExtId = typeof chrome !== "undefined" ? chrome.runtime?.id : undefined;

  // Recover any orphaned tabs attached by THIS extension (never touch user DevTools or other extensions)
  try {
    const targets = await chrome.debugger.getTargets();
    for (const t of targets || []) {
      if (!t.attached || typeof t.tabId !== "number") continue;
      if (myExtId && t.extensionId !== myExtId) continue;
      ids.add(t.tabId);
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

const MOUSE_BUTTON_BITS = { left: 1, right: 2, middle: 4 };

export async function clickAt(tabId, x, y, button = "left", clickCount = 1) {
  const btn = Object.prototype.hasOwnProperty.call(MOUSE_BUTTON_BITS, button) ? button : "left";
  const mask = MOUSE_BUTTON_BITS[btn];
  const count = Math.min(Math.max(Number(clickCount) || 1, 1), 3);

  await sendCommand(tabId, "Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x,
    y,
    button: "none",
    buttons: 0,
  });

  for (let i = 1; i <= count; i++) {
    await sendCommand(tabId, "Input.dispatchMouseEvent", {
      type: "mousePressed",
      x,
      y,
      button: btn,
      buttons: mask,
      clickCount: i,
    });
    await sendCommand(tabId, "Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x,
      y,
      button: btn,
      buttons: 0,
      clickCount: i,
    });
  }
}

export async function insertText(tabId, text) {
  await sendCommand(tabId, "Input.insertText", { text: String(text) });
}

const SPECIAL_KEYS = {
  enter: { key: "Enter", code: "Enter", keyCode: 13, text: "\r" },
  return: { key: "Enter", code: "Enter", keyCode: 13, text: "\r" },
  tab: { key: "Tab", code: "Tab", keyCode: 9 },
  escape: { key: "Escape", code: "Escape", keyCode: 27 },
  esc: { key: "Escape", code: "Escape", keyCode: 27 },
  backspace: { key: "Backspace", code: "Backspace", keyCode: 8 },
  delete: { key: "Delete", code: "Delete", keyCode: 46 },
  del: { key: "Delete", code: "Delete", keyCode: 46 },
  insert: { key: "Insert", code: "Insert", keyCode: 45 },
  ins: { key: "Insert", code: "Insert", keyCode: 45 },
  space: { key: " ", code: "Space", keyCode: 32, text: " " },
  " ": { key: " ", code: "Space", keyCode: 32, text: " " },
  arrowup: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  up: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  arrowdown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  down: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  arrowleft: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  left: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  arrowright: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
  right: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
  home: { key: "Home", code: "Home", keyCode: 36 },
  end: { key: "End", code: "End", keyCode: 35 },
  pageup: { key: "PageUp", code: "PageUp", keyCode: 33 },
  pagedown: { key: "PageDown", code: "PageDown", keyCode: 34 },
  contextmenu: { key: "ContextMenu", code: "ContextMenu", keyCode: 93 },
  clear: { key: "Clear", code: "NumLock", keyCode: 12 },
  plus: { key: "+", code: "Equal", keyCode: 187, text: "+" },
  "+": { key: "+", code: "Equal", keyCode: 187, text: "+" },
  minus: { key: "-", code: "Minus", keyCode: 189, text: "-" },
  "-": { key: "-", code: "Minus", keyCode: 189, text: "-" },
  "=": { key: "=", code: "Equal", keyCode: 187, text: "=" },
  "/": { key: "/", code: "Slash", keyCode: 191, text: "/" },
  ".": { key: ".", code: "Period", keyCode: 190, text: "." },
  ",": { key: ",", code: "Comma", keyCode: 188, text: "," },
  ";": { key: ";", code: "Semicolon", keyCode: 186, text: ";" },
  "'": { key: "'", code: "Quote", keyCode: 222, text: "'" },
  "[": { key: "[", code: "BracketLeft", keyCode: 219, text: "[" },
  "]": { key: "]", code: "BracketRight", keyCode: 221, text: "]" },
  "\\": { key: "\\", code: "Backslash", keyCode: 220, text: "\\" },
  "`": { key: "`", code: "Backquote", keyCode: 192, text: "`" },
};
for (let n = 1; n <= 12; n++) {
  SPECIAL_KEYS[`f${n}`] = { key: `F${n}`, code: `F${n}`, keyCode: 111 + n };
}

const MOD_BITS = {
  alt: 1,
  ctrl: 2,
  control: 2,
  meta: 4,
  cmd: 4,
  command: 4,
  shift: 8,
};

export function parseKeyCombo(combo) {
  const raw = String(combo ?? "");
  if (!raw.trim() && raw !== " ") throw new Error("Empty key combo");
  if (raw === " ") return { modifiers: 0, mainKeyRaw: " " };

  const trimmed = raw.trim();
  if (trimmed === "+") return { modifiers: 0, mainKeyRaw: "+" };

  let mainKeyRaw = "";
  let prefix = trimmed;

  // Handle trailing literal "+" such as "Control++" or "Control+Shift++"
  if (trimmed.endsWith("++")) {
    mainKeyRaw = "+";
    prefix = trimmed.slice(0, -2);
  } else {
    const parts = trimmed
      .split("+")
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts.length === 0) throw new Error("Empty key combo");
    mainKeyRaw = parts.pop();
    prefix = parts.join("+");
  }

  let modifiers = 0;
  for (const mod of prefix
    .split("+")
    .map((p) => p.trim())
    .filter(Boolean)) {
    const bit = MOD_BITS[mod.toLowerCase()];
    if (bit) modifiers |= bit;
  }
  return { modifiers, mainKeyRaw };
}

export function resolveKeyDescriptor(combo) {
  const { modifiers, mainKeyRaw } = parseKeyCombo(combo);
  const lower = mainKeyRaw.toLowerCase();
  const hasCtrlAltMeta = Boolean(modifiers & (1 | 2 | 4));
  const hasShift = Boolean(modifiers & 8);

  const special = SPECIAL_KEYS[lower];
  if (special) {
    const text = hasCtrlAltMeta ? undefined : special.text;
    return {
      modifiers,
      key: special.key,
      code: special.code,
      keyCode: special.keyCode,
      text,
      unmodifiedText: text,
    };
  }

  if (mainKeyRaw.length === 1) {
    const upper = mainKeyRaw.toUpperCase();
    const isLetter = upper >= "A" && upper <= "Z";
    const isDigit = upper >= "0" && upper <= "9";
    if (isLetter) {
      const shifted = hasShift || mainKeyRaw === upper;
      const effectiveKey = shifted ? upper : lower;
      return {
        modifiers,
        key: effectiveKey,
        code: `Key${upper}`,
        keyCode: upper.charCodeAt(0),
        text: hasCtrlAltMeta ? undefined : effectiveKey,
        unmodifiedText: hasCtrlAltMeta ? undefined : lower,
      };
    }
    return {
      modifiers,
      key: mainKeyRaw,
      code: isDigit ? `Digit${upper}` : undefined,
      keyCode: upper.charCodeAt(0),
      text: hasCtrlAltMeta ? undefined : mainKeyRaw,
      unmodifiedText: hasCtrlAltMeta ? undefined : mainKeyRaw,
    };
  }

  return { modifiers, key: mainKeyRaw, code: mainKeyRaw, keyCode: 0 };
}

export async function pressKey(tabId, combo) {
  const def = resolveKeyDescriptor(combo);

  await sendCommand(tabId, "Input.dispatchKeyEvent", {
    type: def.text ? "keyDown" : "rawKeyDown",
    key: def.key,
    code: def.code,
    windowsVirtualKeyCode: def.keyCode,
    nativeVirtualKeyCode: def.keyCode,
    modifiers: def.modifiers,
    ...(def.text
      ? { text: def.text, unmodifiedText: def.unmodifiedText ?? def.text }
      : {}),
  });

  await sendCommand(tabId, "Input.dispatchKeyEvent", {
    type: "keyUp",
    key: def.key,
    code: def.code,
    windowsVirtualKeyCode: def.keyCode,
    nativeVirtualKeyCode: def.keyCode,
    modifiers: def.modifiers,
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
    const size = metrics?.cssContentSize || metrics?.contentSize || {};
    const width = Math.ceil(size.width || 1280);
    const rawHeight = Math.ceil(size.height || 800);
    const height = Math.min(Math.max(rawHeight, 200), 12000);
    params.captureBeyondViewport = true;
    params.clip = { x: 0, y: 0, width: Math.min(Math.max(width, 200), 2560), height, scale: 1 };
  }

  const res = await sendCommand(tabId, "Page.captureScreenshot", params);
  return {
    data: res.data,
    mimeType: imgFormat === "png" ? "image/png" : "image/jpeg",
    fullPage: Boolean(fullPage),
  };
}

const LIKELY_BLOCK_RE =
  /^\s*(return\b|const\b|let\b|var\b|for\b|while\b|if\b|try\b|switch\b|function\b|async\s+function\b)/;

function isSyntaxErrorDetails(details) {
  if (!details) return false;
  const cls = String(details.exception?.className || "");
  const desc = String(details.exception?.description || details.text || "");
  return cls === "SyntaxError" || desc.includes("SyntaxError");
}

export async function evalInPage(tabId, code) {
  const trimmed = String(code ?? "").trim();
  if (!trimmed) return undefined;

  const evalWrapped = (wrapped) =>
    sendCommand(tabId, "Runtime.evaluate", {
      expression: wrapped,
      awaitPromise: true,
      returnByValue: true,
    });

  // Strip a single trailing semicolon on simple expressions so "document.title;" returns the title in 1 call
  const noSemi = trimmed.replace(/;+$/, "");
  const exprSource = !noSemi.includes(";") ? noSemi : trimmed;
  const exprWrapped = `(async () => (\n${exprSource}\n))()`;
  const bodyWrapped = `(async () => {\n${trimmed}\n})()`;

  let res;
  if (LIKELY_BLOCK_RE.test(trimmed)) {
    res = await evalWrapped(bodyWrapped);
    if (isSyntaxErrorDetails(res?.exceptionDetails)) {
      res = await evalWrapped(exprWrapped);
    }
  } else {
    res = await evalWrapped(exprWrapped);
    if (isSyntaxErrorDetails(res?.exceptionDetails)) {
      res = await evalWrapped(bodyWrapped);
    }
  }

  if (res?.exceptionDetails) {
    const text =
      res.exceptionDetails.exception?.description ||
      res.exceptionDetails.text ||
      "JavaScript evaluation failed";
    throw new Error(text);
  }
  return res?.result?.value;
}
