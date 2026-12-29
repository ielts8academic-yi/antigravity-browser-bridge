import test from "node:test";
import assert from "node:assert/strict";
import { createMockChrome } from "./helpers/mock-chrome.mjs";
import { overlayShowAction, overlayClear } from "../extension/agent-overlay.js";

test("P0-4: cdp clickAt + type sequence makes <= 1 storage.session.get, 1 alarms.create, 0 alarms.clear", async () => {
  const mock = createMockChrome({ sessionStore: { ag_attached_tabs: [] } });
  globalThis.chrome = mock.chrome;

  const cdp = await import(`../extension/cdp.js?perf=${Date.now()}`);
  cdp.setAutoDetachMinutes(2);

  await cdp.clickAt(10, 100, 100);
  await cdp.pressKey(10, "Control+a");
  await cdp.insertText(10, "hi");
  await cdp.pressKey(10, "Enter");

  assert.ok(
    mock.calls.storageSessionGet <= 1,
    `expected <= 1 storage.session.get, got ${mock.calls.storageSessionGet}`
  );
  assert.equal(mock.calls.alarmsCreate.length, 1, "expected 1 debounced alarms.create");
  assert.equal(mock.calls.alarmsClear.length, 0, "expected 0 alarms.clear during active typing");
});

test("P0-4: tab-groups ensureTabGrouped zero-IPC fast path when already in cached managed group", async () => {
  const mock = createMockChrome({
    sessionStore: {
      ag_tab_groups_v1: { "1::antigravity": 5 },
      ag_managed_group_ids_v1: [5],
    },
    tabs: [{ id: 10, windowId: 1, groupId: 5, url: "https://example.com", pinned: false }],
    tabGroups: [{ id: 5, windowId: 1, title: "Antigravity", color: "blue", collapsed: false }],
  });
  globalThis.chrome = mock.chrome;

  const tg = await import(`../extension/tab-groups.js?perf=${Date.now()}`);
  const res = await tg.ensureTabGrouped({
    id: 10,
    windowId: 1,
    groupId: 5,
    url: "https://example.com",
    pinned: false,
  });

  assert.equal(res.grouped, true);
  assert.equal(res.cached, true);
  assert.equal(res.groupId, 5);
  assert.equal(mock.calls.tabsGet, 0, "expected 0 tabs.get calls on cached fast path");
  assert.equal(mock.calls.tabGroupsGet, 0, "expected 0 tabGroups.get calls on cached fast path");
});

test("P0-4: overlayClear cancels pending double-click ripple timers", async () => {
  let spawnedRipples = 0;
  const makeNode = (tag = "DIV") => ({
    tagName: tag,
    id: "",
    className: "",
    style: {
      setProperty() {},
      removeProperty() {},
    },
    children: [],
    isConnected: true,
    shadowRoot: null,
    setAttribute() {},
    attachShadow(opts) {
      const sh = makeNode("#shadow");
      if (!opts || opts.mode !== "closed") {
        this.shadowRoot = sh;
      }
      return sh;
    },
    appendChild(child) {
      this.children.push(child);
      if (child.className === "ag-ripple") spawnedRipples++;
      return child;
    },
    remove() {
      this.isConnected = false;
    },
    querySelector() {
      return makeNode("SPAN");
    },
    getBoundingClientRect() {
      return { left: 0, top: 0, width: 10, height: 10 };
    },
    classList: {
      add() {},
      remove() {},
    },
  });

  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  let hostRef = null;
  globalThis.window = { innerWidth: 1280, innerHeight: 800 };
  globalThis.document = {
    documentElement: {
      appendChild(el) {
        hostRef = el;
      },
    },
    createElement(tag) {
      return makeNode(tag);
    },
    getElementById(id) {
      return hostRef && hostRef.id === id ? hostRef : null;
    },
  };

  try {
    overlayShowAction({
      kind: "move_and_click",
      label: "Click test",
      x: 50,
      y: 60,
      glideMs: 10,
      clickCount: 2,
    });
    const cleared = overlayClear();
    assert.equal(cleared.cleared, true);
    assert.equal(globalThis.window.__agOverlayDispatch, undefined);
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(spawnedRipples, 0, "pending ripple timers must be cancelled by overlayClear()");
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
  }
});

test("P0-4: background two-tier overlayDispatch and background glide skip (< 25ms)", async () => {
  const mock = createMockChrome({
    localStore: {
      enabled: false,
      showAgentCursor: true,
      cursorGlideMs: 200,
    },
    tabs: [{ id: 42, windowId: 1, active: false, groupId: -1, url: "https://example.com", title: "Ex" }],
    executeScriptImpl: async ({ func, args }) => {
      if (func.name === "pageResolveTarget") {
        return [{ result: { found: true, x: 50, y: 60, rect: { left: 40, top: 50, width: 20, height: 20 }, text: "Go" } }];
      }
      if (func.name === "overlayDispatch") {
        assert.ok(func.toString().length < 350);
        return [{ result: { ok: true } }];
      }
      if (func.name === "overlayShowAction") {
        assert.equal(args[0].glideMs, 0, "background tab must force glideMs = 0");
        assert.equal(args[0].kind, "move_and_click");
        return [{ result: { ok: true } }];
      }
      return [{ result: { ok: true } }];
    },
  });
  globalThis.chrome = mock.chrome;

  let capturedCmd = null;
  globalThis.WebSocket = class {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    constructor() {
      this.readyState = 1;
      this.listeners = new Map();
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    send(data) {
      capturedCmd = JSON.parse(data);
    }
    close() {}
  };

  // Trigger via runtime message? Better: drive through WS cmd after enabling + auth_ok
  mock.localStore.enabled = true;
  mock.localStore.relayUrl = "https://relay.example.com";
  mock.localStore.token = "tok-test-123";

  let activeSocket = null;
  const OrigWS = globalThis.WebSocket;
  globalThis.WebSocket = class extends OrigWS {
    constructor(url) {
      super(url);
      activeSocket = this;
      queueMicrotask(() => {
        for (const fn of this.listeners.get("open") || []) fn();
        for (const fn of this.listeners.get("message") || []) {
          fn({ data: JSON.stringify({ type: "auth_ok", room: "default" }) });
        }
      });
    }
  };

  await import(`../extension/background.js?perf4=${Date.now()}`);
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(activeSocket, "background.js should open a socket");

  const runCmd = async (id, action, params) => {
    capturedCmd = null;
    for (const fn of activeSocket.listeners.get("message") || []) {
      await fn({ data: JSON.stringify({ type: "cmd", id, action, params }) });
    }
    await new Promise((r) => setTimeout(r, 15));
    return capturedCmd;
  };

  // First click on background tab 42 bootstraps via overlayShowAction and skips 200ms glide sleep
  try {
    const t0 = performance.now();
    const r1 = await runCmd("c1", "click", { tabId: 42, x: 50, y: 60 });
    const elapsed = performance.now() - t0;
    assert.equal(r1.ok, true);
    assert.ok(elapsed < 80, `expected no 200ms glide delay on background tab, got ${elapsed.toFixed(1)}ms`);

    // Second click uses tiny overlayDispatch fast path instead of re-injecting overlayShowAction
    const beforeCount = mock.calls.executeScript.length;
    const r2 = await runCmd("c2", "click", { tabId: 42, x: 70, y: 80 });
    assert.equal(r2.ok, true);
    const newCalls = mock.calls.executeScript.slice(beforeCount);
    assert.equal(newCalls.length, 1);
    assert.equal(newCalls[0].func.name, "overlayDispatch");
  } finally {
    await new Promise((resolve) => {
      for (const fn of mock.listeners.get("runtime.onMessage") || []) {
        fn({ type: "disconnect" }, {}, resolve);
      }
    });
  }
});
