import test from "node:test";
import assert from "node:assert/strict";
import { createMockChrome } from "./helpers/mock-chrome.mjs";

test("P0-6: closing unrelated tab after SW restart does NOT wipe ag_attached_tabs", async () => {
  const sessionStore = { ag_attached_tabs: [10] };
  const mock = createMockChrome({ sessionStore });
  globalThis.chrome = mock.chrome;

  await import(`../extension/cdp.js?restartA=${Date.now()}`);
  mock.emit("tabs.onRemoved", 99);
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(mock.calls.storageSessionSet, 0, "unrelated tab close must not write session storage");
  assert.deepEqual(sessionStore.ag_attached_tabs, [10]);
});

test("P0-6: lowercase 'not attached' triggers CDP self-heal reattach and retry", async () => {
  const sessionStore = { ag_attached_tabs: [10] };
  const mock = createMockChrome({ sessionStore });
  let sendAttempts = 0;
  mock.chrome.debugger.sendCommand = async (target, method, params) => {
    mock.calls.debuggerSendCommand.push({ target, method, params });
    sendAttempts++;
    if (sendAttempts === 1) {
      throw new Error("Debugger is not attached to the tab with id: 10.");
    }
    return { ok: true };
  };
  globalThis.chrome = mock.chrome;

  const cdp = await import(`../extension/cdp.js?selfheal=${Date.now()}`);
  await cdp.sendCommand(10, "Input.insertText", { text: "a" });

  assert.equal(mock.calls.debuggerAttach.length, 1, "should re-attach once");
  assert.equal(sendAttempts, 2, "should retry sendCommand once after re-attach");
});

test("P0-6: DevTools ownership conflict throws actionable error and does not track tab", async () => {
  const sessionStore = { ag_attached_tabs: [] };
  const mock = createMockChrome({ sessionStore });
  mock.chrome.debugger.attach = async () => {
    throw new Error("Another debugger is already attached to the tab with id: 10.");
  };
  mock.chrome.debugger.sendCommand = async () => {
    throw new Error("Debugger is not attached to the tab with id: 10.");
  };
  globalThis.chrome = mock.chrome;

  const cdp = await import(`../extension/cdp.js?devtools=${Date.now()}`);
  await assert.rejects(() => cdp.ensureAttached(10), /DevTools/i);
  assert.deepEqual(sessionStore.ag_attached_tabs, []);
});

test("P0-6: tab-groups concurrent startup hydration shares Promise so both callers see managedGroupIds", async () => {
  const sessionStore = {
    ag_tab_groups_v1: { "1::antigravity": 77 },
    ag_managed_group_ids_v1: [77],
  };
  const mock = createMockChrome({
    sessionStore,
    storageSessionGetDelayMs: 30,
    tabs: [
      { id: 1, windowId: 1, groupId: 77, url: "https://a.example", pinned: false },
      { id: 2, windowId: 1, groupId: 77, url: "https://b.example", pinned: false },
    ],
    tabGroups: [{ id: 77, windowId: 1, title: "Antigravity", color: "blue", collapsed: false }],
  });
  globalThis.chrome = mock.chrome;

  const tg = await import(`../extension/tab-groups.js?race=${Date.now()}`);
  const [r1, r2] = await Promise.all([
    tg.ensureTabGrouped({ id: 1, windowId: 1, groupId: 77, url: "https://a.example", pinned: false }),
    tg.ensureTabGrouped({ id: 2, windowId: 1, groupId: 77, url: "https://b.example", pinned: false }),
  ]);

  assert.equal(r1.grouped, true);
  assert.equal(r2.grouped, true);
  assert.equal(r1.groupId, 77);
  assert.equal(r2.groupId, 77);
  assert.equal(mock.calls.storageSessionGet, 1, "concurrent startup calls must share one storage.session.get");
});

test("P0-6: pendingUrl protects antigravity.google.com and unmanaged custom 'Research' group is not adopted", async () => {
  const mock = createMockChrome({
    sessionStore: {},
    tabs: [{ id: 5, windowId: 1, groupId: -1, url: "https://example.com", pinned: false }],
    tabGroups: [{ id: 9, windowId: 1, title: "Research", color: "green", collapsed: false }],
  });
  globalThis.chrome = mock.chrome;

  const tg = await import(`../extension/tab-groups.js?protect=${Date.now()}`);
  const policy = tg.evaluateAutoGroupPolicy({
    id: 5,
    url: "",
    pendingUrl: "https://antigravity.google.com/chat",
    pinned: false,
    groupId: -1,
  });
  assert.deepEqual(policy, { allowed: false, reason: "protected_host" });

  const groupRes = await tg.ensureTabGrouped(
    { id: 5, windowId: 1, groupId: -1, url: "https://example.com", pinned: false },
    { title: "Research" }
  );
  assert.equal(groupRes.grouped, true);
  assert.notEqual(groupRes.groupId, 9, "must not adopt unmanaged user 'Research' group");
  assert.ok(!mock.sessionStore.ag_managed_group_ids_v1.includes(9));
});
