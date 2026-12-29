// Smart Tab Group manager for Antigravity Browser Bridge (MV3-resilient).
// Persists window-scoped managed group IDs in chrome.storage.session so tab grouping
// survives Manifest V3 service worker restarts, while protecting pinned tabs,
// antigravity.google.com, and user-created tab groups.

const SESSION_GROUPS_KEY = "ag_tab_groups_v1";
const SESSION_MANAGED_IDS_KEY = "ag_managed_group_ids_v1";
const SESSION_GROUP_COLORS_KEY = "ag_group_colors_v1";

export const VALID_GROUP_COLORS = [
  "grey",
  "blue",
  "red",
  "yellow",
  "green",
  "pink",
  "purple",
  "cyan",
  "orange",
];

export const DEFAULT_GROUP_TITLE = "Antigravity";
export const DEFAULT_GROUP_COLOR = "blue";
export const PROTECTED_GROUP_HOSTS = ["antigravity.google.com"];

const TAB_GROUP_ID_NONE =
  typeof chrome !== "undefined" && chrome.tabGroups?.TAB_GROUP_ID_NONE !== undefined
    ? chrome.tabGroups.TAB_GROUP_ID_NONE
    : -1;

// Map key: `${windowId}::${normalizedTitle}` -> groupId
let groupKeyMap = new Map();
let managedGroupIds = new Set();
let groupColorMap = new Map(); // groupId -> colorName
let sessionLoadPromise = null;

// Per-key mutex so concurrent open_tab calls do not race and create duplicate groups
const keyLocks = new Map();

function withKeyLock(key, fn) {
  const prev = keyLocks.get(key) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  keyLocks.set(key, next);
  next.finally(() => {
    if (keyLocks.get(key) === next) {
      keyLocks.delete(key);
    }
  });
  return next;
}

export function normalizeGroupTitle(raw, fallback = DEFAULT_GROUP_TITLE) {
  const cleaned = String(raw ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 32);
  return cleaned || fallback;
}

export function normalizeGroupColor(raw, fallback = DEFAULT_GROUP_COLOR) {
  const candidate = String(raw ?? "")
    .trim()
    .toLowerCase();
  return VALID_GROUP_COLORS.includes(candidate) ? candidate : fallback;
}

export function isProtectedGroupHost(url, extraHosts = PROTECTED_GROUP_HOSTS) {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase().replace(/^\.+|\.+$/g, "");
    for (const h of extraHosts) {
      const target = String(h || "").trim().toLowerCase().replace(/^\.+|\.+$/g, "");
      if (!target) continue;
      if (host === target || host.endsWith(`.${target}`)) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

export function isTabGroupsSupported() {
  return Boolean(
    typeof chrome !== "undefined" &&
      chrome.tabs &&
      typeof chrome.tabs.group === "function" &&
      chrome.tabGroups &&
      typeof chrome.tabGroups.update === "function"
  );
}

function ensureSessionLoaded() {
  if (!sessionLoadPromise) {
    sessionLoadPromise = (async () => {
      try {
        if (chrome.storage?.session) {
          const data = await chrome.storage.session.get([
            SESSION_GROUPS_KEY,
            SESSION_MANAGED_IDS_KEY,
            SESSION_GROUP_COLORS_KEY,
          ]);
          const obj = data?.[SESSION_GROUPS_KEY];
          if (obj && typeof obj === "object") {
            for (const [k, v] of Object.entries(obj)) {
              if (typeof v === "number") groupKeyMap.set(k, v);
            }
          }
          const ids = data?.[SESSION_MANAGED_IDS_KEY];
          if (Array.isArray(ids)) {
            for (const id of ids) {
              if (typeof id === "number") managedGroupIds.add(id);
            }
          }
          const colorsObj = data?.[SESSION_GROUP_COLORS_KEY];
          if (colorsObj && typeof colorsObj === "object") {
            for (const [k, v] of Object.entries(colorsObj)) {
              const id = Number(k);
              if (Number.isInteger(id) && typeof v === "string") {
                groupColorMap.set(id, normalizeGroupColor(v));
              }
            }
          }
        }
      } catch {
        sessionLoadPromise = null; // allow retry on transient error
      }
    })();
  }
  return sessionLoadPromise;
}

async function persistSessionState() {
  try {
    if (chrome.storage?.session) {
      await chrome.storage.session.set({
        [SESSION_GROUPS_KEY]: Object.fromEntries(groupKeyMap.entries()),
        [SESSION_MANAGED_IDS_KEY]: Array.from(managedGroupIds),
        [SESSION_GROUP_COLORS_KEY]: Object.fromEntries(groupColorMap.entries()),
      });
    }
  } catch {
    // ignore storage errors
  }
}

function makeGroupKey(windowId, title) {
  return `${windowId}::${String(title || DEFAULT_GROUP_TITLE).toLowerCase()}`;
}

async function forgetGroupId(groupId) {
  await ensureSessionLoaded();
  let changed = false;
  if (managedGroupIds.delete(groupId)) changed = true;
  if (groupColorMap.delete(groupId)) changed = true;
  for (const [k, v] of groupKeyMap.entries()) {
    if (v === groupId) {
      groupKeyMap.delete(k);
      changed = true;
    }
  }
  if (changed) {
    await persistSessionState();
  }
}

if (typeof chrome !== "undefined" && chrome.tabGroups?.onRemoved) {
  chrome.tabGroups.onRemoved.addListener((group) => {
    if (typeof group?.id === "number") {
      forgetGroupId(group.id).catch(() => {});
    }
  });
}

if (typeof chrome !== "undefined" && chrome.tabGroups?.onUpdated) {
  chrome.tabGroups.onUpdated.addListener((group) => {
    if (typeof group?.id === "number" && typeof group?.color === "string") {
      ensureSessionLoaded()
        .then(async () => {
          const norm = normalizeGroupColor(group.color);
          if (groupColorMap.get(group.id) !== norm) {
            groupColorMap.set(group.id, norm);
            await persistSessionState();
          }
        })
        .catch(() => {});
    }
  });
}

/**
 * Returns the cached or live color name for a tab group (0 Chrome IPC on cache hit).
 */
export async function getGroupColor(groupId) {
  if (!isTabGroupsSupported()) return null;
  if (typeof groupId !== "number" || groupId < 0 || groupId === TAB_GROUP_ID_NONE) {
    return null;
  }
  await ensureSessionLoaded();
  if (groupColorMap.has(groupId)) {
    return groupColorMap.get(groupId);
  }
  try {
    const group = await chrome.tabGroups.get(groupId);
    if (group?.color) {
      const norm = normalizeGroupColor(group.color);
      groupColorMap.set(groupId, norm);
      await persistSessionState();
      return norm;
    }
  } catch {
    // group no longer exists
  }
  return null;
}

async function verifyExistingGroup(groupId, expectedWindowId) {
  if (typeof groupId !== "number" || groupId === TAB_GROUP_ID_NONE) return null;
  try {
    const group = await chrome.tabGroups.get(groupId);
    if (!group) return null;
    if (typeof expectedWindowId === "number" && group.windowId !== expectedWindowId) {
      return null;
    }
    return group;
  } catch {
    await forgetGroupId(groupId);
    return null;
  }
}

async function findReusableGroup(windowId, title, defaultTitle = DEFAULT_GROUP_TITLE) {
  const key = makeGroupKey(windowId, title);
  const cachedId = groupKeyMap.get(key);
  if (typeof cachedId === "number") {
    const verified = await verifyExistingGroup(cachedId, windowId);
    if (verified) return verified;
  }

  // Fallback after session reset: only auto-adopt an unmanaged group if it matches
  // the extension's default group title (e.g. "Antigravity"), or if already tracked in managedGroupIds.
  try {
    const groups = await chrome.tabGroups.query({ windowId });
    const wanted = title.toLowerCase();
    const isDefaultName = wanted === String(defaultTitle || DEFAULT_GROUP_TITLE).trim().toLowerCase();
    for (const g of groups || []) {
      if (String(g.title || "").trim().toLowerCase() !== wanted) continue;
      if (managedGroupIds.has(g.id) || isDefaultName) {
        groupKeyMap.set(key, g.id);
        managedGroupIds.add(g.id);
        if (typeof g.color === "string") {
          groupColorMap.set(g.id, normalizeGroupColor(g.color));
        }
        await persistSessionState();
        return g;
      }
    }
  } catch {
    // ignore query errors
  }
  return null;
}

/**
 * Pure policy check determining whether a tab should be auto-grouped.
 * Exported for unit testing.
 */
export function evaluateAutoGroupPolicy(tab, options = {}) {
  const {
    autoGroupEnabled = true,
    force = false,
    explicitGroupFlag = undefined,
    managedIds = managedGroupIds,
    protectedHosts = PROTECTED_GROUP_HOSTS,
  } = options;

  if (explicitGroupFlag === false) {
    return { allowed: false, reason: "caller_opted_out" };
  }
  if (!force && !autoGroupEnabled) {
    return { allowed: false, reason: "auto_group_disabled" };
  }
  if (!tab || typeof tab.id !== "number") {
    return { allowed: false, reason: "invalid_tab" };
  }
  if (tab.pinned) {
    return { allowed: false, reason: "pinned_tab" };
  }
  const effectiveUrl = tab.url || tab.pendingUrl || "";
  if (!force && isProtectedGroupHost(effectiveUrl, protectedHosts)) {
    return { allowed: false, reason: "protected_host" };
  }
  const hasGroup =
    typeof tab.groupId === "number" && tab.groupId !== TAB_GROUP_ID_NONE && tab.groupId >= 0;
  if (!force && hasGroup && !managedIds.has(tab.groupId)) {
    return { allowed: false, reason: "user_group_preserved", existingGroupId: tab.groupId };
  }
  return { allowed: true };
}

/**
 * Auto-group a single tab into either the default Antigravity group or an optional task group.
 * Never throws; returns a structured status object.
 */
export async function ensureTabGrouped(tab, options = {}) {
  if (!isTabGroupsSupported()) {
    return { grouped: false, reason: "unsupported" };
  }
  await ensureSessionLoaded();

  const policyOptions = {
    autoGroupEnabled: options.autoGroupEnabled !== false,
    force: Boolean(options.force),
    explicitGroupFlag: options.explicitGroupFlag,
    managedIds: managedGroupIds,
    ...(options.protectedHosts ? { protectedHosts: options.protectedHosts } : {}),
  };

  const policy = evaluateAutoGroupPolicy(tab, policyOptions);

  if (!policy.allowed) {
    return {
      grouped: false,
      reason: policy.reason,
      ...(policy.existingGroupId !== undefined ? { groupId: policy.existingGroupId } : {}),
    };
  }

  const resolvedDefaultTitle = normalizeGroupTitle(options.defaultTitle, DEFAULT_GROUP_TITLE);
  const title = normalizeGroupTitle(options.title, resolvedDefaultTitle);
  const color = normalizeGroupColor(
    options.color,
    normalizeGroupColor(options.defaultColor, DEFAULT_GROUP_COLOR)
  );
  const windowId = tab.windowId;
  const key = makeGroupKey(windowId, title);

  // Zero-IPC fast path when tab is already in the cached managed group for this key
  if (
    !options.color &&
    !options.forceTitleUpdate &&
    typeof tab.groupId === "number" &&
    tab.groupId >= 0 &&
    groupKeyMap.get(key) === tab.groupId &&
    managedGroupIds.has(tab.groupId)
  ) {
    return {
      grouped: true,
      created: false,
      cached: true,
      groupId: tab.groupId,
      title,
      color: groupColorMap.get(tab.groupId) || color,
    };
  }

  return withKeyLock(key, async () => {
    try {
      // Refresh live tab state in case it was closed, pinned, moved, or navigated while waiting
      const liveTab = await chrome.tabs.get(tab.id).catch(() => null);
      if (!liveTab) {
        return { grouped: false, reason: "tab_closed" };
      }
      const livePolicy = evaluateAutoGroupPolicy(liveTab, {
        ...policyOptions,
        managedIds: managedGroupIds,
      });
      if (!livePolicy.allowed) {
        return {
          grouped: false,
          reason: livePolicy.reason,
          ...(livePolicy.existingGroupId !== undefined ? { groupId: livePolicy.existingGroupId } : {}),
        };
      }

      const existing = await findReusableGroup(liveTab.windowId, title, resolvedDefaultTitle);
      if (existing && liveTab.groupId === existing.id) {
        // Update color/title if explicitly overridden on this call
        let effectiveColor =
          typeof existing.color === "string" ? normalizeGroupColor(existing.color) : color;
        if (options.color || options.forceTitleUpdate) {
          await chrome.tabGroups
            .update(existing.id, {
              title,
              ...(options.color ? { color } : {}),
            })
            .catch(() => {});
          if (options.color) effectiveColor = color;
        }
        if (groupColorMap.get(existing.id) !== effectiveColor) {
          groupColorMap.set(existing.id, effectiveColor);
          await persistSessionState();
        }
        return {
          grouped: true,
          created: false,
          groupId: existing.id,
          title: existing.title || title,
          color: effectiveColor,
        };
      }

      let groupId;
      let created = false;
      if (existing) {
        groupId = await chrome.tabs.group({
          tabIds: [liveTab.id],
          groupId: existing.id,
        });
      } else {
        groupId = await chrome.tabs.group({
          tabIds: [liveTab.id],
          createProperties: { windowId: liveTab.windowId },
        });
        created = true;
      }

      const effectiveColor =
        created || options.color
          ? color
          : typeof existing?.color === "string"
            ? normalizeGroupColor(existing.color)
            : color;
      groupKeyMap.set(makeGroupKey(liveTab.windowId, title), groupId);
      managedGroupIds.add(groupId);
      groupColorMap.set(groupId, effectiveColor);
      await persistSessionState();

      if (created || options.color || options.forceTitleUpdate) {
        await chrome.tabGroups
          .update(groupId, {
            title,
            color,
            collapsed: false,
          })
          .catch(() => {});
      }

      return {
        grouped: true,
        created,
        groupId,
        title,
        color: effectiveColor,
      };
    } catch (err) {
      return {
        grouped: false,
        reason: "error",
        error: String(err?.message || err),
      };
    }
  });
}

/**
 * List all open tab groups (with managedByAgent flag), pruned against live browser state.
 */
export async function listTabGroups() {
  if (!isTabGroupsSupported()) return [];
  await ensureSessionLoaded();
  try {
    const groups = await chrome.tabGroups.query({});
    const liveIds = new Set((groups || []).map((g) => g.id));
    let dirty = false;
    for (const id of Array.from(managedGroupIds)) {
      if (!liveIds.has(id)) {
        managedGroupIds.delete(id);
        dirty = true;
      }
    }
    for (const [k, v] of groupKeyMap.entries()) {
      if (!liveIds.has(v)) {
        groupKeyMap.delete(k);
        dirty = true;
      }
    }
    for (const id of Array.from(groupColorMap.keys())) {
      if (!liveIds.has(id)) {
        groupColorMap.delete(id);
        dirty = true;
      }
    }
    for (const g of groups || []) {
      if (typeof g?.id === "number" && typeof g?.color === "string") {
        const norm = normalizeGroupColor(g.color);
        if (groupColorMap.get(g.id) !== norm) {
          groupColorMap.set(g.id, norm);
          dirty = true;
        }
      }
    }
    if (dirty) await persistSessionState();

    return (groups || []).map((g) => ({
      id: g.id,
      windowId: g.windowId,
      title: g.title || "",
      color: g.color || "grey",
      collapsed: Boolean(g.collapsed),
      managedByAgent: managedGroupIds.has(g.id),
    }));
  } catch {
    return [];
  }
}

export async function listAgentGroups() {
  const all = await listTabGroups();
  return all.filter((g) => g.managedByAgent);
}

/**
 * Explicitly group tabs or update an existing tab group's metadata.
 */
export async function groupTabsExplicit({
  tabIds = [],
  tabs: preloadedTabs = undefined,
  groupId = undefined,
  title = undefined,
  color = undefined,
  collapsed = undefined,
  defaultTitle = DEFAULT_GROUP_TITLE,
  defaultColor = DEFAULT_GROUP_COLOR,
} = {}) {
  if (!isTabGroupsSupported()) {
    throw new Error("chrome.tabGroups API is not available in this browser.");
  }
  await ensureSessionLoaded();

  let targetGroupId = typeof groupId === "number" ? groupId : undefined;
  let existingGroupMeta = null;
  const groupedTabIds = [];

  if (Array.isArray(tabIds) && tabIds.length > 0) {
    const preloadedById = new Map();
    if (Array.isArray(preloadedTabs)) {
      for (const pt of preloadedTabs) {
        if (pt && typeof pt.id === "number") preloadedById.set(pt.id, pt);
      }
    }
    const validIds = tabIds.filter((id) => typeof id === "number");
    const fetched = await Promise.all(
      validIds.map((id) => preloadedById.get(id) || chrome.tabs.get(id))
    );
    const tabs = [];
    for (const t of fetched) {
      if (t.pinned) {
        throw new Error(`Tab ${t.id} is pinned and cannot be added to a tab group.`);
      }
      tabs.push(t);
    }
    if (tabs.length === 0) {
      throw new Error("No valid unpinned tabIds supplied.");
    }

    const windowId = tabs[0].windowId;
    if (tabs.some((t) => t.windowId !== windowId)) {
      throw new Error("All tabIds passed to group_tabs must belong to the same browser window.");
    }

    const resolvedTitle = title !== undefined ? normalizeGroupTitle(title, defaultTitle) : undefined;
    if (targetGroupId === undefined && resolvedTitle) {
      const existing = await findReusableGroup(windowId, resolvedTitle, defaultTitle);
      if (existing) {
        targetGroupId = existing.id;
        existingGroupMeta = existing;
      }
    }

    if (targetGroupId !== undefined) {
      const verified = existingGroupMeta || (await verifyExistingGroup(targetGroupId, windowId));
      if (!verified) {
        throw new Error(`Tab group ${targetGroupId} not found in window ${windowId}.`);
      }
      existingGroupMeta = verified;
      targetGroupId = await chrome.tabs.group({
        tabIds: tabs.map((t) => t.id),
        groupId: verified.id,
      });
    } else {
      targetGroupId = await chrome.tabs.group({
        tabIds: tabs.map((t) => t.id),
        createProperties: { windowId },
      });
    }
    groupedTabIds.push(...tabs.map((t) => t.id));
  } else if (targetGroupId === undefined) {
    throw new Error("group_tabs requires either tabIds or an existing groupId.");
  }

  const updatePatch = {};
  if (title !== undefined) {
    updatePatch.title = normalizeGroupTitle(title, defaultTitle);
  }
  if (color !== undefined) {
    updatePatch.color = normalizeGroupColor(color, defaultColor);
  }
  if (typeof collapsed === "boolean") {
    updatePatch.collapsed = collapsed;
  }

  // Ensure brand-new group has at least default title & avoid redundant tabGroups.get calls
  const currentGroup = existingGroupMeta || (await chrome.tabGroups.get(targetGroupId));
  if (!currentGroup.title && updatePatch.title === undefined) {
    updatePatch.title = normalizeGroupTitle(defaultTitle, DEFAULT_GROUP_TITLE);
  }
  let updated = currentGroup;
  if (Object.keys(updatePatch).length > 0) {
    updated = (await chrome.tabGroups.update(targetGroupId, updatePatch)) || {
      ...currentGroup,
      ...updatePatch,
    };
  }

  managedGroupIds.add(updated.id);
  if (updated.title) {
    groupKeyMap.set(makeGroupKey(updated.windowId, updated.title), updated.id);
  }
  if (typeof updated.color === "string") {
    groupColorMap.set(updated.id, normalizeGroupColor(updated.color));
  }
  await persistSessionState();

  return {
    groupId: updated.id,
    windowId: updated.windowId,
    title: updated.title || "",
    color: updated.color || "grey",
    collapsed: Boolean(updated.collapsed),
    tabIds: groupedTabIds,
  };
}

/**
 * Ungroup specific tabs, or ungroup all tabs inside Antigravity-managed groups.
 * Falls back to per-tab ungrouping if one tab closed or moved mid-flight, and prunes emptied groups.
 */
export async function ungroupTabsExplicit({ tabIds = [], agentOnly = true } = {}) {
  if (!isTabGroupsSupported()) {
    throw new Error("chrome.tabGroups API is not available in this browser.");
  }
  await ensureSessionLoaded();

  let idsToUngroup = [];
  if (Array.isArray(tabIds) && tabIds.length > 0) {
    idsToUngroup = Array.from(new Set(tabIds.filter((id) => typeof id === "number")));
  } else {
    const allTabs = await chrome.tabs.query({});
    for (const t of allTabs) {
      if (typeof t.groupId !== "number" || t.groupId === TAB_GROUP_ID_NONE || t.groupId < 0) {
        continue;
      }
      if (!agentOnly || managedGroupIds.has(t.groupId)) {
        idsToUngroup.push(t.id);
      }
    }
  }

  if (idsToUngroup.length === 0) {
    return { ungrouped: 0, tabIds: [] };
  }

  let succeeded = [];
  let skipped = [];
  try {
    await chrome.tabs.ungroup(idsToUngroup);
    succeeded = idsToUngroup;
  } catch {
    // One or more tabs closed or moved mid-flight — fall back per-tab so remaining tabs still ungroup
    const settled = await Promise.allSettled(
      idsToUngroup.map(async (id) => {
        await chrome.tabs.ungroup(id);
        return id;
      })
    );
    for (let i = 0; i < settled.length; i++) {
      if (settled[i].status === "fulfilled") succeeded.push(idsToUngroup[i]);
      else skipped.push(idsToUngroup[i]);
    }
  }

  // Immediately prune emptied groups from session tracking
  await listTabGroups().catch(() => {});

  return {
    ungrouped: succeeded.length,
    tabIds: succeeded,
    ...(skipped.length > 0 ? { skipped } : {}),
  };
}
