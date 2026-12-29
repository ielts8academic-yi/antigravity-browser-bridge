import test from "node:test";
import assert from "node:assert/strict";

function makeEl(id, { value = "", checked = false, textContent = "" } = {}) {
  const listeners = new Map();
  const classes = new Set();
  return {
    id,
    value,
    checked,
    disabled: false,
    textContent,
    type: id === "token" ? "password" : "text",
    dataset: {},
    style: { cssText: "" },
    scrollTop: 0,
    children: [],
    className: "",
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      toggle: (c, force) => (force === undefined ? (classes.has(c) ? classes.delete(c) : classes.add(c)) : force ? classes.add(c) : classes.delete(c)),
      contains: (c) => classes.has(c),
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatch(type) {
      for (const fn of listeners.get(type) || []) fn({ target: this });
    },
    append(...nodes) {
      this.children.push(...nodes);
    },
    appendChild(n) {
      this.children.push(n);
      return n;
    },
    replaceChildren(frag) {
      this.children = [...(frag.children || [])];
    },
  };
}

test("P1-7: dirty edits preserved across live state_update, double-click Ungroup restores label, withButtonBusy locks save_and_connect, autoDetachMinutes preserved, snippets cached", async () => {
  const ids = [
    "statusBadge", "errorBanner", "connectToggleBtn", "pauseBtn", "detachBtn",
    "followAgentBtn", "followAgentLabel", "ungroupBtn",
    "relayUrl", "token", "toggleTokenBtn", "room", "saveConnectBtn", "testBtn", "testResult",
    "autoGroupTabs", "defaultGroupTitle", "defaultGroupColor", "showAgentCursor",
    "hideOverlayInScreenshots", "cursorGlideMs", "cursorGlideLabel", "saveAgentBtn", "clearOverlayBtn", "agentSaved",
    "denylist", "allowEval", "autoDetach", "saveSafetyBtn", "safetySaved",
    "activityList", "clearLogBtn", "mcpSnippet", "envSnippet", "curlSnippet", "copyFeedback",
    "tab-setup", "tab-agent", "tab-safety",
  ];
  const els = new Map(ids.map((id) => [id, makeEl(id)]));
  els.get("ungroupBtn").textContent = "Ungroup Tabs";
  els.get("detachBtn").textContent = "Detach";

  let mcpWrites = 0;
  let mcpVal = "";
  Object.defineProperty(els.get("mcpSnippet"), "textContent", {
    get: () => mcpVal,
    set: (v) => { mcpWrites++; mcpVal = v; },
  });

  const sent = [];
  let pendingConnectResolve = null;
  const runtimeListeners = [];

  globalThis.document = {
    activeElement: null,
    getElementById: (id) => els.get(id) || null,
    querySelectorAll: () => [],
    createElement: (tag) => makeEl(tag),
    createDocumentFragment: () => ({ children: [], appendChild(n) { this.children.push(n); } }),
  };

  globalThis.chrome = {
    runtime: {
      onMessage: { addListener: (fn) => runtimeListeners.push(fn) },
      sendMessage: (msg) => {
        sent.push(msg);
        if (msg.type === "get_state") {
          return Promise.resolve({
            status: "connected",
            lastError: "",
            settings: {
              enabled: true,
              relayUrl: "https://relay.example.com",
              room: "default",
              token: "tok",
              denylist: ["bank.example"],
              autoDetachMinutes: 5,
              log: [{ ts: 1, action: "list_tabs", ok: true, ms: 5, target: "" }],
            },
          });
        }
        if (msg.type === "ungroup_agent_tabs") {
          return Promise.resolve({ ungrouped: 2 });
        }
        if (msg.type === "save_and_connect") {
          return new Promise((resolve) => {
            pendingConnectResolve = () => resolve({
              status: "connected",
              lastError: "",
              settings: { enabled: true, relayUrl: msg.relayUrl, room: msg.room, log: [] },
            });
          });
        }
        if (msg.type === "save_settings") {
          return Promise.resolve({
            status: "connected",
            lastError: "",
            settings: { enabled: true, relayUrl: "https://relay.example.com", room: "default", ...msg, log: [] },
          });
        }
        return Promise.resolve({});
      },
    },
  };

  const origSetTimeout = globalThis.setTimeout;
  const timers = [];
  globalThis.setTimeout = (fn, ms) => {
    const id = origSetTimeout(fn, ms);
    timers.push({ id, fn, ms });
    return id;
  };

  try {
    await import(`../extension/popup.js?p17=${Date.now()}`);
    await new Promise((r) => origSetTimeout(r, 20));

    // Initial hydration
    assert.equal(els.get("denylist").value, "bank.example");
    assert.equal(els.get("autoDetach").checked, true);
    assert.equal(mcpWrites, 1);

    // 1. Dirty blurred field preserved across live state_update while activityList updates
    els.get("denylist").value = "bank.example\ndraft.example";
    els.get("tab-safety").dispatch("input");
    globalThis.document.activeElement = els.get("allowEval");

    for (let i = 2; i <= 11; i++) {
      for (const fn of runtimeListeners) {
        fn({
          type: "state_update",
          state: {
            status: "connected",
            lastError: "",
            settings: {
              enabled: true,
              relayUrl: "https://relay.example.com",
              room: "default",
              denylist: ["bank.example"],
              autoDetachMinutes: 5,
              log: [{ ts: i, action: "click", ok: true, ms: 10, target: `#b${i}` }],
            },
          },
        });
      }
    }
    assert.equal(els.get("denylist").value, "bank.example\ndraft.example");
    assert.equal(els.get("activityList").children.length, 1);
    assert.equal(els.get("activityList").children[0].children[0].children[0].textContent, "click");
    assert.equal(mcpWrites, 1, "snippets must not rebuild when relayUrl/room unchanged");

    // 2. Custom autoDetachMinutes (5) preserved on Save Safety Settings
    els.get("saveSafetyBtn").dispatch("click");
    await new Promise((r) => origSetTimeout(r, 20));
    const saveSafety = sent.find((m) => m.type === "save_settings");
    assert.equal(saveSafety.autoDetachMinutes, 5);

    // 3. Double-click Ungroup Tabs always restores "Ungroup Tabs"
    els.get("ungroupBtn").dispatch("click");
    await new Promise((r) => origSetTimeout(r, 15));
    els.get("ungroupBtn").dispatch("click");
    await new Promise((r) => origSetTimeout(r, 15));
    // Invoke latest reset timer manually so test stays instant
    const resetTimers = timers.filter((t) => t.ms === 1800);
    for (const t of resetTimers) {
      clearTimeout(t.id);
      t.fn();
    }
    assert.equal(els.get("ungroupBtn").textContent, "Ungroup Tabs");

    // 4. withButtonBusy prevents double save_and_connect
    els.get("saveConnectBtn").dispatch("click");
    els.get("saveConnectBtn").dispatch("click");
    await new Promise((r) => origSetTimeout(r, 10));
    assert.equal(sent.filter((m) => m.type === "save_and_connect").length, 1);
    pendingConnectResolve();
    await new Promise((r) => origSetTimeout(r, 15));
    assert.equal(els.get("saveConnectBtn").disabled, false);
  } finally {
    for (const t of timers) clearTimeout(t.id);
    globalThis.setTimeout = origSetTimeout;
  }
});
