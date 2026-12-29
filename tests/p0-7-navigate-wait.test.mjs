import test from "node:test";
import assert from "node:assert/strict";
import { createMockChrome } from "./helpers/mock-chrome.mjs";

async function bootBackgroundWithMock(mock) {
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

  await import(`../extension/background.js?p07=${Date.now()}-${Math.random()}`);
  await new Promise((r) => setTimeout(r, 20));

  return async (id, action, params) => {
    lastRes = null;
    for (const fn of activeSocket.listeners.get("message") || []) {
      await fn({ data: JSON.stringify({ type: "cmd", id, action, params }) });
    }
    return lastRes;
  };
}

test("P0-7: navigate ignores stale old 'complete', handles fast cached nav, rejects on close, handles #hash, and protects antigravity.google.com", async () => {
  const mock = createMockChrome({
    localStore: {
      enabled: true,
      relayUrl: "https://relay.example.com",
      token: "tok-test-123",
      showAgentCursor: false,
    },
    tabs: [
      { id: 1, windowId: 1, active: true, groupId: -1, url: "https://old.example/", title: "Old", status: "complete" },
      { id: 2, windowId: 1, active: false, groupId: -1, url: "https://fast.example/", title: "FastOld", status: "complete" },
      { id: 3, windowId: 1, active: false, groupId: -1, url: "https://close.example/", title: "CloseMe", status: "complete" },
      { id: 4, windowId: 1, active: false, groupId: -1, url: "https://a.example/page", title: "PageA", status: "complete" },
      { id: 5, windowId: 1, active: false, groupId: -1, url: "https://other.example/", title: "Other", status: "complete" },
    ],
  });

  const origUpdate = mock.chrome.tabs.update.bind(mock.chrome.tabs);
  mock.chrome.tabs.update = async (id, patch) => {
    mock.calls.tabsUpdate.push({ id, patch });
    if (id === 1) {
      // Stale old "complete" stays for 40ms before loading -> complete
      setTimeout(() => {
        const t = mock.tabsMap.get(1);
        t.status = "loading";
        mock.emit("tabs.onUpdated", 1, { status: "loading" }, { ...t });
        setTimeout(() => {
          t.status = "complete";
          t.url = patch.url;
          t.title = "New";
          mock.emit("tabs.onUpdated", 1, { status: "complete", url: patch.url }, { ...t });
        }, 30);
      }, 40);
      return { ...mock.tabsMap.get(1) };
    }
    if (id === 2) {
      // Fast synchronous cached nav inside tabs.update before waiter.start() runs
      const t = mock.tabsMap.get(2);
      t.status = "complete";
      t.url = patch.url;
      t.title = "FastNew";
      mock.emit("tabs.onUpdated", 2, { status: "complete", url: patch.url }, { ...t });
      return { ...t };
    }
    if (id === 3) {
      // Tab closed mid-navigation
      setTimeout(() => {
        mock.tabsMap.delete(3);
        mock.emit("tabs.onRemoved", 3);
      }, 30);
      return { ...mock.tabsMap.get(3) };
    }
    if (id === 4) {
      // Hash-only jump (no loading event)
      return origUpdate(id, { url: patch.url });
    }
    if (id === 5) {
      const t = mock.tabsMap.get(5);
      t.status = "loading";
      setTimeout(() => {
        t.status = "complete";
        t.url = patch.url;
        t.title = "Antigravity";
        mock.emit("tabs.onUpdated", 5, { status: "complete", url: patch.url }, { ...t });
      }, 15);
      return { ...t };
    }
    return origUpdate(id, patch);
  };

  const runCmd = await bootBackgroundWithMock(mock);

  try {
    // 1. Stale old "complete" ignored
    const r1 = await runCmd("n1", "navigate", { tabId: 1, url: "https://new.example/" });
    assert.equal(r1.ok, true);
    assert.equal(r1.data.url, "https://new.example/");
    assert.equal(r1.data.title, "New");

    // 2. Fast cached nav before waiter.start()
    const tFast = performance.now();
    const r2 = await runCmd("n2", "navigate", { tabId: 2, url: "https://fast-new.example/" });
    assert.equal(r2.ok, true);
    assert.equal(r2.data.url, "https://fast-new.example/");
    assert.ok(performance.now() - tFast < 200);

    // 3. Tab closed mid-load rejects in < 150ms
    const tClose = performance.now();
    const r3 = await runCmd("n3", "navigate", { tabId: 3, url: "https://never.example/" });
    assert.equal(r3.ok, false);
    assert.match(r3.error, /closed/i);
    assert.ok(performance.now() - tClose < 150);

    // 4. Hash-only jump settles within <= 400ms
    const tHash = performance.now();
    const r4 = await runCmd("n4", "navigate", { tabId: 4, url: "https://a.example/page#section2" });
    assert.equal(r4.ok, true);
    assert.ok(performance.now() - tHash <= 400);

    // 5. Navigating to antigravity.google.com skips auto-grouping
    const r5 = await runCmd("n5", "navigate", { tabId: 5, url: "https://antigravity.google.com/chat" });
    assert.equal(r5.ok, true);
    assert.equal(r5.data.group.grouped, false);
    assert.equal(r5.data.group.reason, "protected_host");
  } finally {
    await new Promise((resolve) => {
      for (const fn of mock.listeners.get("runtime.onMessage") || []) {
        fn({ type: "disconnect" }, {}, resolve);
      }
    });
  }
});
