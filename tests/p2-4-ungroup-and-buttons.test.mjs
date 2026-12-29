import test from "node:test";
import assert from "node:assert/strict";
import { createMockChrome } from "./helpers/mock-chrome.mjs";

test("P2-4: ungroupTabsExplicit falls back per-tab on partial failure and prunes emptied managed groups immediately", async () => {
  const mock = createMockChrome({
    sessionStore: {
      ag_tab_groups_v1: { "1::antigravity": 5 },
      ag_managed_group_ids_v1: [5],
      ag_group_colors_v1: { 5: "purple" },
    },
    tabs: [
      { id: 1, windowId: 1, groupId: 5, url: "https://a.example.com" },
      { id: 3, windowId: 1, groupId: 5, url: "https://c.example.com" },
    ],
    tabGroups: [{ id: 5, windowId: 1, title: "Antigravity", color: "purple", collapsed: false }],
  });

  // Override ungroup: fail when batch includes closed tab 2, succeed for open tabs 1 & 3, and delete emptied group 5
  const origUngroup = mock.chrome.tabs.ungroup.bind(mock.chrome.tabs);
  mock.chrome.tabs.ungroup = async (ids) => {
    if (Array.isArray(ids)) {
      if (ids.includes(2)) throw new Error("No tab with id: 2");
      return origUngroup(ids);
    }
    if (ids === 2) throw new Error("No tab with id: 2");
    await origUngroup(ids);
    const remaining = Array.from(mock.tabsMap.values()).filter((t) => t.groupId === 5);
    if (remaining.length === 0) {
      mock.groupsMap.delete(5);
    }
  };
  globalThis.chrome = mock.chrome;

  const tg = await import(`../extension/tab-groups.js?p2_4=${Date.now()}`);
  const res = await tg.ungroupTabsExplicit({ tabIds: [1, 2, 3, 1] });
  assert.deepEqual(res, { ungrouped: 2, tabIds: [1, 3], skipped: [2] });

  // Group 5 should be immediately pruned without waiting for onRemoved
  assert.deepEqual(mock.sessionStore.ag_managed_group_ids_v1, []);
  assert.equal(mock.sessionStore.ag_group_colors_v1[5], undefined);
});

test("P2-4: cdp.clickAt sends accurate CDP buttons bitmask (0 on move/release, 1/2/4 on press)", async () => {
  const mock = createMockChrome({ sessionStore: { ag_attached_tabs: [10] } });
  globalThis.chrome = mock.chrome;

  const cdp = await import(`../extension/cdp.js?p2_4=${Date.now()}`);
  await cdp.clickAt(10, 50, 60, "left", 1);
  await cdp.clickAt(10, 50, 60, "right", 1);
  await cdp.clickAt(10, 50, 60, "middle", 1);

  const mouseEvents = mock.calls.debuggerSendCommand
    .filter((c) => c.method === "Input.dispatchMouseEvent")
    .map((c) => ({ type: c.params.type, button: c.params.button, buttons: c.params.buttons }));

  assert.deepEqual(mouseEvents, [
    { type: "mouseMoved", button: "none", buttons: 0 },
    { type: "mousePressed", button: "left", buttons: 1 },
    { type: "mouseReleased", button: "left", buttons: 0 },
    { type: "mouseMoved", button: "none", buttons: 0 },
    { type: "mousePressed", button: "right", buttons: 2 },
    { type: "mouseReleased", button: "right", buttons: 0 },
    { type: "mouseMoved", button: "none", buttons: 0 },
    { type: "mousePressed", button: "middle", buttons: 4 },
    { type: "mouseReleased", button: "middle", buttons: 0 },
  ]);
});
