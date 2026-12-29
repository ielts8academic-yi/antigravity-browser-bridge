import test from "node:test";
import assert from "node:assert/strict";
import { createMockChrome } from "./helpers/mock-chrome.mjs";

test("P0-5: clearOverlayAllTabs only hits tracked tabs in parallel, tolerates hung renderer, and enforces denylist on explicit clear_overlay", async () => {
  const tabs = Array.from({ length: 100 }, (_, i) => ({
    id: i + 1,
    windowId: 1,
    active: i === 0,
    groupId: -1,
    url: i + 1 === 99 ? "https://accounts.google.com/signin" : `https://example.com/p${i + 1}`,
    title: `Tab ${i + 1}`,
  }));

  const sessionStore = { ag_overlay_tabs_v1: [12, 47] };
  const scriptTargets = [];

  const mock = createMockChrome({
    sessionStore,
    localStore: {
      enabled: true,
      relayUrl: "https://relay.example.com",
      token: "tok-test-123",
    },
    tabs,
    executeScriptImpl: async ({ target, func }) => {
      scriptTargets.push({ tabId: target.tabId, fn: func.name });
      if (target.tabId === 12) {
        // Hung renderer — never resolves
        return new Promise(() => {});
      }
      await new Promise((r) => setTimeout(r, 10));
      return [{ result: { cleared: true } }];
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
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    send(data) {
      lastRes = JSON.parse(data);
    }
    close() {}
  };

  // Fresh import simulates SW restart loading [12, 47] from sessionStore
  await import(`../extension/background.js?p05=${Date.now()}`);
  await new Promise((r) => setTimeout(r, 20));

  const runCmd = async (id, action, params) => {
    lastRes = null;
    for (const fn of activeSocket.listeners.get("message") || []) {
      await fn({ data: JSON.stringify({ type: "cmd", id, action, params }) });
    }
    return lastRes;
  };

  try {
    // 1. Explicit clear_overlay on blocked tab 99 must throw denylist error without executeScript
    const blockedRes = await runCmd("b1", "clear_overlay", { tabId: 99 });
    assert.equal(blockedRes.ok, false);
    assert.match(blockedRes.error, /denylist/i);
    assert.equal(scriptTargets.length, 0);

    // 2. clear_overlay (all) runs ONLY on tracked tabs [12, 47], tolerates hung tab 12 within ~1500ms
    const t0 = performance.now();
    const clearAllRes = await runCmd("c1", "clear_overlay", {});
    const elapsed = performance.now() - t0;

    assert.equal(clearAllRes.ok, true);
    assert.equal(clearAllRes.data.cleared, 1, "tab 47 clears while hung tab 12 times out cleanly");
    assert.deepEqual(
      scriptTargets.map((s) => s.tabId).sort((a, b) => a - b),
      [12, 47],
      "must NEVER inject into the other 98 untouched tabs"
    );
    assert.ok(elapsed >= 1400 && elapsed < 2200, `expected ~1500ms timeout, got ${elapsed.toFixed(0)}ms`);
    assert.deepEqual(sessionStore.ag_overlay_tabs_v1, [], "both IDs must be pruned from session store");
  } finally {
    await new Promise((resolve) => {
      for (const fn of mock.listeners.get("runtime.onMessage") || []) {
        fn({ type: "disconnect" }, {}, resolve);
      }
    });
  }
});
