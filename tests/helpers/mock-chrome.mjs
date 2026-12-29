// Minimal shared MV3 Chrome API mock for zero-dependency Node.js unit tests.

export function createMockChrome({
  sessionStore = {},
  localStore = {},
  tabs = [],
  tabGroups = [],
  alarms = {},
  debuggerTargets = [],
  executeScriptImpl = async () => [{ result: { ok: true } }],
  storageSessionGetDelayMs = 0,
  storageSessionGetImpl = null,
} = {}) {
  const listeners = new Map();
  const makeEvent = (name) => {
    if (!listeners.has(name)) listeners.set(name, new Set());
    return {
      addListener(fn) {
        listeners.get(name).add(fn);
      },
      removeListener(fn) {
        listeners.get(name).delete(fn);
      },
      hasListener(fn) {
        return listeners.get(name).has(fn);
      },
      listenerCount() {
        return listeners.get(name).size;
      },
    };
  };

  const emit = (name, ...args) => {
    const set = listeners.get(name);
    if (!set) return;
    for (const fn of Array.from(set)) {
      fn(...args);
    }
  };

  const calls = {
    storageSessionGet: 0,
    storageSessionSet: 0,
    storageLocalGet: 0,
    storageLocalSet: 0,
    alarmsCreate: [],
    alarmsClear: [],
    alarmsGet: [],
    tabsGet: 0,
    tabsQuery: 0,
    tabsCreate: [],
    tabsUpdate: [],
    tabsRemove: [],
    tabsGroup: [],
    tabsUngroup: [],
    tabGroupsGet: 0,
    tabGroupsQuery: 0,
    tabGroupsUpdate: [],
    debuggerAttach: [],
    debuggerDetach: [],
    debuggerSendCommand: [],
    executeScript: [],
    runtimeSendMessage: [],
  };

  const tabsMap = new Map(tabs.map((t) => [t.id, { ...t }]));
  const groupsMap = new Map(tabGroups.map((g) => [g.id, { ...g }]));
  const alarmsMap = new Map(Object.entries(alarms));
  let nextGroupId = Math.max(100, ...groupsMap.keys(), 100) + 1;
  let nextTabId = Math.max(1000, ...tabsMap.keys(), 1000) + 1;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const chrome = {
    storage: {
      session: {
        async get(keys) {
          calls.storageSessionGet++;
          if (storageSessionGetDelayMs > 0) await sleep(storageSessionGetDelayMs);
          if (storageSessionGetImpl) return storageSessionGetImpl(keys, sessionStore);
          if (keys === undefined || keys === null) return { ...sessionStore };
          const list = Array.isArray(keys) ? keys : typeof keys === "string" ? [keys] : Object.keys(keys);
          const out = {};
          for (const k of list) {
            if (k in sessionStore) out[k] = structuredClone(sessionStore[k]);
          }
          return out;
        },
        async set(items) {
          calls.storageSessionSet++;
          for (const [k, v] of Object.entries(items || {})) {
            sessionStore[k] = structuredClone(v);
          }
        },
      },
      local: {
        async get(keys) {
          calls.storageLocalGet++;
          if (keys === undefined || keys === null) return { ...localStore };
          const list = Array.isArray(keys) ? keys : typeof keys === "string" ? [keys] : Object.keys(keys);
          const out = {};
          for (const k of list) {
            if (k in localStore) out[k] = structuredClone(localStore[k]);
          }
          return out;
        },
        async set(items) {
          calls.storageLocalSet++;
          for (const [k, v] of Object.entries(items || {})) {
            localStore[k] = structuredClone(v);
          }
        },
      },
    },
    alarms: {
      async get(name) {
        calls.alarmsGet.push(name);
        return alarmsMap.get(name) || null;
      },
      async create(name, info) {
        calls.alarmsCreate.push({ name, info });
        alarmsMap.set(name, { name, ...info });
      },
      async clear(name) {
        calls.alarmsClear.push(name);
        return alarmsMap.delete(name);
      },
      onAlarm: makeEvent("alarms.onAlarm"),
    },
    tabs: {
      async get(id) {
        calls.tabsGet++;
        const t = tabsMap.get(id);
        if (!t) throw new Error(`No tab with id: ${id}`);
        return { ...t };
      },
      async query(q = {}) {
        calls.tabsQuery++;
        return Array.from(tabsMap.values())
          .filter((t) => {
            if (q.active !== undefined && Boolean(t.active) !== q.active) return false;
            if (q.windowId !== undefined && t.windowId !== q.windowId) return false;
            return true;
          })
          .map((t) => ({ ...t }));
      },
      async create(opts) {
        calls.tabsCreate.push(opts);
        const tab = {
          id: nextTabId++,
          windowId: 1,
          index: tabsMap.size,
          groupId: -1,
          title: "",
          url: "",
          pendingUrl: opts.url,
          active: Boolean(opts.active),
          pinned: false,
          status: "loading",
          incognito: false,
        };
        tabsMap.set(tab.id, tab);
        return { ...tab };
      },
      async update(id, patch) {
        calls.tabsUpdate.push({ id, patch });
        const t = tabsMap.get(id);
        if (!t) throw new Error(`No tab with id: ${id}`);
        Object.assign(t, patch);
        return { ...t };
      },
      async remove(id) {
        calls.tabsRemove.push(id);
        tabsMap.delete(id);
        emit("tabs.onRemoved", id);
      },
      async group({ tabIds, groupId, createProperties }) {
        calls.tabsGroup.push({ tabIds, groupId, createProperties });
        let gid = groupId;
        if (gid === undefined) {
          gid = nextGroupId++;
          groupsMap.set(gid, {
            id: gid,
            windowId: createProperties?.windowId ?? 1,
            title: "",
            color: "grey",
            collapsed: false,
          });
        }
        for (const id of tabIds) {
          const t = tabsMap.get(id);
          if (t) t.groupId = gid;
        }
        return gid;
      },
      async ungroup(tabIds) {
        calls.tabsUngroup.push(tabIds);
        const list = Array.isArray(tabIds) ? tabIds : [tabIds];
        for (const id of list) {
          const t = tabsMap.get(id);
          if (t) t.groupId = -1;
        }
      },
      async captureVisibleTab() {
        return "data:image/jpeg;base64,/9j/4AAQSkZJRg==";
      },
      onUpdated: makeEvent("tabs.onUpdated"),
      onRemoved: makeEvent("tabs.onRemoved"),
    },
    tabGroups: {
      TAB_GROUP_ID_NONE: -1,
      async get(id) {
        calls.tabGroupsGet++;
        const g = groupsMap.get(id);
        if (!g) throw new Error(`No group with id: ${id}`);
        return { ...g };
      },
      async query(q = {}) {
        calls.tabGroupsQuery++;
        return Array.from(groupsMap.values())
          .filter((g) => (q.windowId !== undefined ? g.windowId === q.windowId : true))
          .map((g) => ({ ...g }));
      },
      async update(id, patch) {
        calls.tabGroupsUpdate.push({ id, patch });
        const g = groupsMap.get(id);
        if (!g) throw new Error(`No group with id: ${id}`);
        Object.assign(g, patch);
        return { ...g };
      },
      onRemoved: makeEvent("tabGroups.onRemoved"),
      onUpdated: makeEvent("tabGroups.onUpdated"),
    },
    debugger: {
      async attach(target, version) {
        calls.debuggerAttach.push({ target, version });
      },
      async detach(target) {
        calls.debuggerDetach.push({ target });
      },
      async sendCommand(target, method, params) {
        calls.debuggerSendCommand.push({ target, method, params });
        return {};
      },
      async getTargets() {
        return debuggerTargets.map((t) => ({ ...t }));
      },
      onDetach: makeEvent("debugger.onDetach"),
    },
    scripting: {
      async executeScript(details) {
        calls.executeScript.push(details);
        return executeScriptImpl(details);
      },
    },
    runtime: {
      id: "my-ext-id",
      getManifest: () => ({ version: "1.4.0" }),
      onMessage: makeEvent("runtime.onMessage"),
      onInstalled: makeEvent("runtime.onInstalled"),
      onStartup: makeEvent("runtime.onStartup"),
      async sendMessage(msg) {
        calls.runtimeSendMessage.push(msg);
      },
    },
    action: {
      setBadgeText() {},
      setBadgeBackgroundColor() {},
    },
    windows: {
      async update() {},
    },
  };

  return { chrome, calls, emit, sessionStore, localStore, tabsMap, groupsMap, alarmsMap, listeners };
}
