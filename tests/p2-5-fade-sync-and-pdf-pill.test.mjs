import test from "node:test";
import assert from "node:assert/strict";
import { createMockChrome } from "./helpers/mock-chrome.mjs";
import { overlayShowAction, overlaySetHidden, overlayClear } from "../extension/agent-overlay.js";

function setupOverlayDom() {
  const classes = new Set();
  const makeNode = (tag = "DIV") => {
    const node = {
      tagName: tag,
      id: "",
      className: "",
      style: {
        cssText: "",
        props: new Map(),
        setProperty(k, v, p) {
          this.props.set(k, { v, p });
        },
        removeProperty(k) {
          this.props.delete(k);
        },
      },
      isConnected: true,
      shadowRoot: null,
      offsetHeight: 100,
      setAttribute() {},
      attachShadow(opts) {
        const sh = makeNode("#shadow");
        if (!opts || opts.mode !== "closed") this.shadowRoot = sh;
        return sh;
      },
      appendChild(c) {
        return c;
      },
      remove() {
        this.isConnected = false;
      },
      querySelector() {
        return makeNode("SPAN");
      },
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 10, height: 10 }),
      classList: {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        contains: (c) => classes.has(c),
      },
    };
    return node;
  };

  let hostRef = null;
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevRaf = globalThis.requestAnimationFrame;

  globalThis.window = { innerWidth: 1280, innerHeight: 800 };
  globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 1);
  globalThis.document = {
    hidden: false,
    visibilityState: "visible",
    documentElement: {
      appendChild(el) {
        hostRef = el;
      },
    },
    createElement: (tag) => makeNode(tag),
    getElementById: (id) => (hostRef && hostRef.id === id ? hostRef : null),
  };

  return {
    getHost: () => hostRef,
    classes,
    restore() {
      overlayClear();
      globalThis.document = prevDoc;
      globalThis.window = prevWin;
      globalThis.requestAnimationFrame = prevRaf;
    },
  };
}

test("P2-5: overlaySetHidden pauses idle/fade timers beyond original expiry and resumes cleanly on unhide", async () => {
  const env = setupOverlayDom();
  try {
    overlayShowAction({ kind: "badge", label: "Working…", idleMs: 1500 });
    await new Promise((r) => setTimeout(r, 200));
    await overlaySetHidden(true);

    // Wait past the original 1500ms expiry while hidden
    await new Promise((r) => setTimeout(r, 1700));
    assert.ok(env.getHost(), "overlay host must still exist while hidden");
    assert.equal(env.getHost().isConnected, true);
    assert.equal(env.classes.has("ag-fading"), false, "must not start fading while hidden");

    // Unhide: should remain visible briefly, then fade out after paused remaining time (~1500ms + 220ms)
    await overlaySetHidden(false);
    assert.equal(env.getHost().isConnected, true);
    await new Promise((r) => setTimeout(r, 2000));
    assert.equal(env.getHost().isConnected, false, "overlay must fade out cleanly after unhide");
  } finally {
    env.restore();
  }
});

test("P2-5: fetch_pdf shows status pill on tab-scoped fetch and skips overlay on standalone --url", async () => {
  const overlayLabels = [];
  const pdfBytes = new TextEncoder().encode("%PDF-1.4\n%%EOF");
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).includes("/chunk")) {
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    return new Response(pdfBytes, {
      status: 200,
      headers: { "content-type": "application/pdf", "content-length": String(pdfBytes.byteLength) },
    });
  };

  const mock = createMockChrome({
    localStore: {
      enabled: true,
      relayUrl: "https://relay.example.com",
      token: "tok",
      showAgentCursor: true,
      autoGroupTabs: false,
    },
    tabs: [
      {
        id: 55,
        windowId: 1,
        active: false,
        url: "https://example.com/doc.pdf",
        status: "complete",
      },
    ],
    executeScriptImpl: async ({ func, args }) => {
      if (func?.name === "overlayShowAction" || func?.name === "overlayDispatch") {
        overlayLabels.push(args[0]?.label);
        return [{ result: { ok: true } }];
      }
      return [{ result: { ok: true } }];
    },
  });
  globalThis.chrome = mock.chrome;

  let activeSocket = null;
  let lastRes = null;
  globalThis.WebSocket = class {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    constructor() {
      this.readyState = 1;
      this.listeners = new Map();
      activeSocket = this;
      queueMicrotask(() => {
        for (const fn of this.listeners.get("open") || []) fn();
        for (const fn of this.listeners.get("message") || []) {
          fn({ data: JSON.stringify({ type: "auth_ok", room: "default" }) });
        }
      });
    }
    addEventListener(t, fn) {
      if (!this.listeners.has(t)) this.listeners.set(t, []);
      this.listeners.get(t).push(fn);
    }
    send(data) {
      lastRes = JSON.parse(data);
    }
    close() {}
  };

  await import(`../extension/background.js?p2_5=${Date.now()}`);
  await new Promise((r) => setTimeout(r, 25));

  const runCmd = async (id, params) => {
    lastRes = null;
    for (const fn of activeSocket.listeners.get("message") || []) {
      await fn({ data: JSON.stringify({ type: "cmd", id, action: "fetch_pdf", params }) });
    }
    await new Promise((r) => setTimeout(r, 25));
    return lastRes;
  };

  try {
    // 1. Standalone --url without tabId -> ZERO overlay calls
    const rStandalone = await runCmd("p1", { url: "https://example.com/standalone.pdf" });
    assert.equal(rStandalone.ok, true);
    assert.equal(overlayLabels.length, 0);

    // 2. Tab-scoped fetch_pdf -> Fetching + Uploaded status pills
    const rTab = await runCmd("p2", { tabId: 55 });
    assert.equal(rTab.ok, true);
    assert.ok(overlayLabels.some((l) => l.includes("Fetching PDF")));
    assert.ok(overlayLabels.some((l) => l.includes("Uploaded PDF")));
  } finally {
    globalThis.fetch = prevFetch;
    await new Promise((resolve) => {
      for (const fn of mock.listeners.get("runtime.onMessage") || []) {
        fn({ type: "disconnect" }, {}, resolve);
      }
    });
  }
});
