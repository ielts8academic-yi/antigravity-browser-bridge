import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createMockChrome } from "./helpers/mock-chrome.mjs";
import { loadPageHelpers } from "./helpers/load-page-helpers.mjs";
import { overlayShowAction, overlayClear } from "../extension/agent-overlay.js";
import { pageSnapshot } from "../extension/page-tools.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const manifestPath = path.resolve(__dirname, "../extension/manifest.json");

test("P3-1: manifest.json drops activeTab, adds minimum_chrome_version 116, and adds zero new permissions", () => {
  const m = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  assert.equal(m.version, "1.4.0");
  assert.equal(m.minimum_chrome_version, "116");
  assert.equal(m.permissions.includes("activeTab"), false);
  assert.equal(m.permissions.includes("webNavigation"), false);
  assert.deepEqual(m.permissions, [
    "tabs",
    "tabGroups",
    "scripting",
    "debugger",
    "storage",
    "alarms",
  ]);
});

test("P3-2: overlay uses closed Shadow DOM, drops 100vw/100vh, and avoids sync reflow on hidden first draw", () => {
  let cursorRectReads = 0;
  let hostRef = null;
  let shadowMode = null;

  const makeNode = (tag = "DIV") => {
    const node = {
      tagName: tag,
      id: "",
      className: "",
      style: { cssText: "", setProperty() {}, removeProperty() {} },
      isConnected: true,
      shadowRoot: null,
      setAttribute() {},
      attachShadow(opts) {
        shadowMode = opts?.mode;
        const sh = makeNode("#shadow");
        if (opts?.mode !== "closed") this.shadowRoot = sh;
        return sh;
      },
      appendChild: (c) => c,
      remove() {
        this.isConnected = false;
      },
      querySelector: () => makeNode("SPAN"),
      getBoundingClientRect() {
        if (node.className === "ag-cursor") cursorRectReads++;
        return { left: 0, top: 0, width: 10, height: 10 };
      },
      classList: { add() {}, remove() {} },
    };
    return node;
  };

  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  globalThis.window = { innerWidth: 1280, innerHeight: 800 };
  globalThis.document = {
    hidden: true,
    visibilityState: "hidden",
    documentElement: {
      appendChild(el) {
        hostRef = el;
      },
    },
    createElement: (t) => makeNode(t),
    getElementById: (id) => (hostRef && hostRef.id === id ? hostRef : null),
  };

  try {
    overlayShowAction({ kind: "move", label: "Hi", x: 100, y: 200, glideMs: 200 });
    assert.equal(shadowMode, "closed");
    assert.equal(hostRef.shadowRoot, null);
    assert.match(hostRef.style.cssText, /inset:0/);
    assert.doesNotMatch(hostRef.style.cssText, /100vw|100vh/);
    assert.equal(cursorRectReads, 0, "hidden first draw must not call cursor.getBoundingClientRect()");

    // Calling overlayShowAction again reuses the existing host even though host.shadowRoot === null
    const firstHost = hostRef;
    overlayShowAction({ kind: "move", label: "Again", x: 150, y: 220, glideMs: 0 });
    assert.equal(hostRef, firstHost);
  } finally {
    overlayClear();
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
  }
});

test("P3-3: pageSnapshot({ maxTextChars: 0 }) skips body.innerText completely", () => {
  let innerTextCalls = 0;
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  globalThis.window = { innerWidth: 1280, innerHeight: 800, scrollY: 0, location: { href: "https://example.com/" } };
  globalThis.document = {
    title: "NoText",
    documentElement: { scrollHeight: 800 },
    body: {
      get innerText() {
        innerTextCalls++;
        return "Expensive text";
      },
    },
    querySelectorAll: () => [],
    querySelector: () => null,
  };
  loadPageHelpers();
  try {
    const snap = pageSnapshot({ maxTextChars: 0 });
    assert.equal(snap.text, "");
    assert.equal(snap.textTruncated, false);
    assert.equal(innerTextCalls, 0);
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
  }
});

test("P3-3 & P3-4: updateBadge swallows rejected promises and socket error suppresses transient red flash", async () => {
  const statusHistory = [];
  const unhandled = [];
  const onUnhandled = (err) => unhandled.push(err);
  process.on("unhandledRejection", onUnhandled);

  const mock = createMockChrome({
    localStore: {
      enabled: true,
      relayUrl: "https://relay.example.com",
      token: "tok",
    },
  });
  mock.chrome.action.setBadgeText = () => Promise.reject(new Error("Popup tearing down"));
  mock.chrome.action.setBadgeBackgroundColor = () => Promise.reject(new Error("Popup tearing down"));
  const origSendMessage = mock.chrome.runtime.sendMessage.bind(mock.chrome.runtime);
  mock.chrome.runtime.sendMessage = async (msg) => {
    if (msg?.type === "state_update") statusHistory.push(msg.state.rawStatus);
    return origSendMessage(msg);
  };
  globalThis.chrome = mock.chrome;

  let activeSocket = null;
  globalThis.WebSocket = class {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    constructor() {
      this.readyState = 1;
      this.listeners = new Map();
      activeSocket = this;
    }
    addEventListener(t, fn) {
      if (!this.listeners.has(t)) this.listeners.set(t, []);
      this.listeners.get(t).push(fn);
    }
    send() {}
    close() {}
  };

  await import(`../extension/background.js?p3=${Date.now()}`);
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(activeSocket);

  const emitWs = (type, ev = {}) => {
    for (const fn of activeSocket.listeners.get(type) || []) fn(ev);
  };

  try {
    // Authenticate first, then simulate error -> close on authenticated drop
    emitWs("open");
    emitWs("message", { data: JSON.stringify({ type: "auth_ok", room: "default" }) });
    await new Promise((r) => setTimeout(r, 15));
    statusHistory.length = 0;

    emitWs("error");
    assert.equal(statusHistory.includes("error"), false, "error event must not flash red status immediately");

    emitWs("close", { code: 1006, reason: "" });
    assert.deepEqual(statusHistory, ["disconnected"], "authenticated drop must transition once to disconnected");

    // Verify rejected badge promises produced zero unhandled rejections
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(unhandled.length, 0);

    // Verify error during intentional disconnect does not emit error status
    await new Promise((resolve) => {
      for (const fn of mock.listeners.get("runtime.onMessage") || []) {
        fn({ type: "disconnect" }, {}, resolve);
      }
    });
    statusHistory.length = 0;
    emitWs("error");
    assert.equal(statusHistory.includes("error"), false);
  } finally {
    process.off("unhandledRejection", onUnhandled);
    await new Promise((resolve) => {
      for (const fn of mock.listeners.get("runtime.onMessage") || []) {
        fn({ type: "disconnect" }, {}, resolve);
      }
    });
  }
});
