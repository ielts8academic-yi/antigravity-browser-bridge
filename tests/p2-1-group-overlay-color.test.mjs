import test from "node:test";
import assert from "node:assert/strict";
import { createMockChrome } from "./helpers/mock-chrome.mjs";

test("P2-1: getGroupColor caches color with 0 IPC, updates on tabGroups.onUpdated, and resolveOverlayAccent respects precedence", async () => {
  const mock = createMockChrome({
    sessionStore: {
      ag_tab_groups_v1: {},
      ag_managed_group_ids_v1: [],
      ag_group_colors_v1: {},
    },
    localStore: {
      enabled: false,
      defaultGroupColor: "blue",
    },
    tabs: [{ id: 10, windowId: 1, groupId: -1, url: "https://example.com", pinned: false }],
    tabGroups: [{ id: 5, windowId: 1, title: "Research", color: "purple", collapsed: false }],
  });
  globalThis.chrome = mock.chrome;

  const tg = await import(`../extension/tab-groups.js?p2_1=${Date.now()}`);
  const grouped = await tg.groupTabsExplicit({
    tabIds: [10],
    title: "Research",
    color: "purple",
  });
  assert.equal(grouped.color, "purple");
  const gid = grouped.groupId;

  const getsBefore = mock.calls.tabGroupsGet;
  const cachedColor = await tg.getGroupColor(gid);
  assert.equal(cachedColor, "purple");
  assert.equal(mock.calls.tabGroupsGet, getsBefore, "cached getGroupColor must make 0 tabGroups.get IPCs");

  // Live user recolor on the tab strip
  mock.emit("tabGroups.onUpdated", { id: gid, color: "orange" });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(await tg.getGroupColor(gid), "orange");

  // Check session storage persisted color without wiping managedGroupIds
  assert.equal(mock.sessionStore.ag_group_colors_v1[String(gid)], "orange");
  assert.ok(mock.sessionStore.ag_managed_group_ids_v1.includes(gid));

  // Verify resolveOverlayAccent precedence: accentColor > groupColor > cached group color > default
  globalThis.WebSocket = class {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    addEventListener() {}
    close() {}
  };
  const bg = await import(`../extension/background.js?p2_1=${Date.now()}`);
  try {
    assert.equal(await bg.resolveOverlayAccent({ groupId: gid }), "#f97316"); // orange from cache
    assert.equal(await bg.resolveOverlayAccent({ groupId: gid, groupColor: "pink" }), "#ec4899");
    assert.equal(
      await bg.resolveOverlayAccent({ groupId: gid, groupColor: "pink", accentColor: "#112233" }),
      "#112233"
    );
    assert.equal(await bg.resolveOverlayAccent({}), "#3b82f6"); // default blue
  } finally {
    await new Promise((resolve) => {
      for (const fn of mock.listeners.get("runtime.onMessage") || []) {
        fn({ type: "disconnect" }, {}, resolve);
      }
    });
  }
});
