const $ = (id) => document.getElementById(id);

const STATUS_LABELS = {
  connected: "Connected",
  connecting: "Connecting…",
  paused: "Paused",
  auth_error: "Auth Error",
  error: "Error",
  disconnected: "Offline",
};

const DEFAULT_UNGROUP_LABEL = "Ungroup Tabs";
const DEFAULT_DETACH_LABEL = "Detach";

let currentState = null;
let lastLogSignature = "";
let lastSnippetSignature = "";
let preservedAutoDetachMinutes = 2;

const dirtyPanels = new Set();
const hintTimers = new Map();
const buttonResetTimers = new Map();

function send(msg) {
  return chrome.runtime.sendMessage(msg);
}

function showHint(elId, text, cls = "ok", durationMs = 2400) {
  const el = $(elId);
  if (!el) return;
  if (hintTimers.has(elId)) {
    clearTimeout(hintTimers.get(elId));
    hintTimers.delete(elId);
  }
  el.className = cls ? `hint ${cls}` : "hint";
  el.textContent = text;
  if (durationMs > 0 && text) {
    const id = setTimeout(() => {
      hintTimers.delete(elId);
      el.textContent = "";
    }, durationMs);
    hintTimers.set(elId, id);
  }
}

function flashButtonLabel(btn, defaultLabel, tempLabel, durationMs = 1600) {
  if (!btn) return;
  if (buttonResetTimers.has(btn.id)) {
    clearTimeout(buttonResetTimers.get(btn.id));
  }
  btn.textContent = tempLabel;
  const id = setTimeout(() => {
    buttonResetTimers.delete(btn.id);
    btn.textContent = defaultLabel;
  }, durationMs);
  buttonResetTimers.set(btn.id, id);
}

async function withButtonBusy(btn, fn, hintId = null) {
  if (!btn || btn.disabled) return;
  btn.disabled = true;
  try {
    await fn();
  } catch (err) {
    const msg = String(err?.message || err || "Action failed");
    if (hintId) {
      showHint(hintId, msg, "err", 4000);
    } else {
      const banner = $("errorBanner");
      banner.textContent = msg;
      banner.classList.remove("hidden");
    }
  } finally {
    btn.disabled = false;
  }
}

function buildSnippets(settings) {
  const url = (settings?.relayUrl || "https://your-bridge.workers.dev").replace(/\/+$/, "");
  const room = settings?.room || "default";
  const roomQuery = room === "default" ? "" : `?room=${encodeURIComponent(room)}`;

  const mcp = JSON.stringify(
    {
      mcpServers: {
        "my-browser": {
          serverUrl: `${url}/mcp${roomQuery}`,
          headers: {
            Authorization: "Bearer YOUR_RELAY_TOKEN",
          },
        },
      },
    },
    null,
    2
  );

  const env = `BRIDGE_URL=${url}\nBRIDGE_ROOM=${room}\nBRIDGE_TOKEN=YOUR_RELAY_TOKEN`;

  const curl = `curl -H "Authorization: Bearer YOUR_RELAY_TOKEN" "${url}/api/status${roomQuery}"`;

  return { mcp, env, curl };
}

function renderHeaderAndControls(state) {
  const s = state.settings || {};

  const badge = $("statusBadge");
  badge.className = `badge ${state.status}`;
  badge.textContent = STATUS_LABELS[state.status] || state.status;

  const banner = $("errorBanner");
  if (state.lastError) {
    banner.textContent = state.lastError;
    banner.classList.remove("hidden");
  } else {
    banner.classList.add("hidden");
  }

  const toggleBtn = $("connectToggleBtn");
  if (s.enabled) {
    toggleBtn.textContent = "Disconnect";
    toggleBtn.className = "btn danger";
  } else {
    toggleBtn.textContent = "Connect";
    toggleBtn.className = "btn primary";
  }

  const pauseBtn = $("pauseBtn");
  pauseBtn.textContent = s.paused ? "Resume" : "Pause";

  const followBtn = $("followAgentBtn");
  const followOn = Boolean(s.followAgent);
  followBtn.classList.toggle("active", followOn);
  $("followAgentLabel").textContent = followOn ? "Follow Agent: ON" : "Follow Agent: OFF";
}

function renderActivityLog(log) {
  const sig = log.length === 0 ? "empty" : `${log.length}:${log[0].ts}:${log[0].action}:${log[0].ok}`;
  if (sig === lastLogSignature) return;
  lastLogSignature = sig;

  const list = $("activityList");
  const prevScrollTop = list.scrollTop;
  const frag = document.createDocumentFragment();

  if (log.length === 0) {
    const p = document.createElement("p");
    p.className = "empty";
    p.textContent = "No commands yet.";
    frag.appendChild(p);
  } else {
    for (const entry of log) {
      const item = document.createElement("div");
      item.className = "log-item";

      const top = document.createElement("div");
      top.className = "log-top";

      const act = document.createElement("span");
      act.className = `log-action ${entry.ok ? "log-ok" : "log-err"}`;
      act.textContent = String(entry.action || "");

      const timing = document.createElement("span");
      timing.style.cssText = "color:#8b949e;font-size:10.5px";
      const time = new Date(entry.ts).toLocaleTimeString([], { hour12: false });
      timing.textContent = `${time} · ${entry.ms ?? 0}ms`;

      top.append(act, timing);

      const meta = document.createElement("div");
      meta.className = "log-meta";
      meta.textContent = entry.error ? `Error: ${entry.error}` : String(entry.target || "—");

      item.append(top, meta);
      frag.appendChild(item);
    }
  }
  list.replaceChildren(frag);
  list.scrollTop = prevScrollTop;
}

function renderSettingsPanels(s, { force = false } = {}) {
  if (force || !dirtyPanels.has("setup")) {
    if (document.activeElement !== $("relayUrl")) $("relayUrl").value = s.relayUrl || "";
    if ("token" in s && document.activeElement !== $("token")) $("token").value = s.token || "";
    if (document.activeElement !== $("room")) $("room").value = s.room || "default";
  }

  if (force || !dirtyPanels.has("agent")) {
    $("autoGroupTabs").checked = s.autoGroupTabs !== false;
    if (document.activeElement !== $("defaultGroupTitle")) {
      $("defaultGroupTitle").value = s.defaultGroupTitle || "Antigravity";
    }
    if (document.activeElement !== $("defaultGroupColor")) {
      $("defaultGroupColor").value = s.defaultGroupColor || "blue";
    }
    $("showAgentCursor").checked = s.showAgentCursor !== false;
    $("hideOverlayInScreenshots").checked = s.hideOverlayInScreenshots !== false;
    const glideVal = Number.isFinite(Number(s.cursorGlideMs)) ? Number(s.cursorGlideMs) : 200;
    if (document.activeElement !== $("cursorGlideMs")) {
      $("cursorGlideMs").value = String(glideVal);
    }
    $("cursorGlideLabel").textContent = glideVal === 0 ? "(instant)" : `(${glideVal} ms)`;
  }

  if (force || !dirtyPanels.has("safety")) {
    if (document.activeElement !== $("denylist")) {
      $("denylist").value = (s.denylist || []).join("\n");
    }
    $("allowEval").checked = Boolean(s.allowEval);
    $("autoDetach").checked = Number(s.autoDetachMinutes) > 0;
  }

  const snipSig = `${s.relayUrl || ""}|${s.room || "default"}`;
  if (snipSig !== lastSnippetSignature) {
    lastSnippetSignature = snipSig;
    const snippets = buildSnippets(s);
    $("mcpSnippet").textContent = snippets.mcp;
    $("envSnippet").textContent = snippets.env;
    $("curlSnippet").textContent = snippets.curl;
  }
}

function renderState(state, { forceHydrate = false } = {}) {
  if (!state) return;
  currentState = state;
  const s = state.settings || {};

  if (Number(s.autoDetachMinutes) > 0) {
    preservedAutoDetachMinutes = Number(s.autoDetachMinutes);
  }

  renderHeaderAndControls(state);
  renderSettingsPanels(s, { force: forceHydrate });
  renderActivityLog(s.log || []);
}

function bindDirtyTracking(panelId, panelName) {
  const panel = $(panelId);
  if (!panel) return;
  panel.addEventListener("input", () => dirtyPanels.add(panelName));
  panel.addEventListener("change", () => dirtyPanels.add(panelName));
}
bindDirtyTracking("tab-setup", "setup");
bindDirtyTracking("tab-agent", "agent");
bindDirtyTracking("tab-safety", "safety");

// Tabs
document.querySelectorAll(".tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
    document.querySelectorAll(".panel").forEach((p) => p.classList.remove("active"));
    btn.classList.add("active");
    $(`tab-${btn.dataset.tab}`).classList.add("active");
  });
});

// Quick actions
$("connectToggleBtn").addEventListener("click", () => {
  const btn = $("connectToggleBtn");
  withButtonBusy(btn, async () => {
    if (currentState?.settings?.enabled) {
      renderState(await send({ type: "disconnect" }));
    } else {
      const updated = await send({
        type: "save_and_connect",
        relayUrl: $("relayUrl").value,
        token: $("token").value,
        room: $("room").value,
      });
      dirtyPanels.delete("setup");
      renderState(updated, { forceHydrate: true });
    }
  });
});

$("pauseBtn").addEventListener("click", () => {
  withButtonBusy($("pauseBtn"), async () => {
    renderState(await send({ type: "toggle_pause" }));
  });
});

$("detachBtn").addEventListener("click", () => {
  const btn = $("detachBtn");
  withButtonBusy(btn, async () => {
    const res = await send({ type: "detach_all" });
    const count = Number(res?.detached) || 0;
    flashButtonLabel(btn, DEFAULT_DETACH_LABEL, count > 0 ? `Detached (${count})` : "Detached", 1400);
  });
});

$("followAgentBtn").addEventListener("click", () => {
  withButtonBusy($("followAgentBtn"), async () => {
    renderState(await send({ type: "toggle_follow_agent" }));
  });
});

$("ungroupBtn").addEventListener("click", () => {
  const btn = $("ungroupBtn");
  withButtonBusy(btn, async () => {
    const res = await send({ type: "ungroup_agent_tabs" });
    flashButtonLabel(
      btn,
      DEFAULT_UNGROUP_LABEL,
      res?.ungrouped ? `Ungrouped (${res.ungrouped})` : "No agent groups",
      1800
    );
  });
});

// Setup panel
$("toggleTokenBtn").addEventListener("click", () => {
  const input = $("token");
  const isPass = input.type === "password";
  input.type = isPass ? "text" : "password";
  $("toggleTokenBtn").textContent = isPass ? "Hide" : "Show";
});

$("saveConnectBtn").addEventListener("click", () => {
  withButtonBusy(
    $("saveConnectBtn"),
    async () => {
      showHint("testResult", "", "");
      const updated = await send({
        type: "save_and_connect",
        relayUrl: $("relayUrl").value,
        token: $("token").value,
        room: $("room").value,
      });
      dirtyPanels.delete("setup");
      renderState(updated, { forceHydrate: true });
    },
    "testResult"
  );
});

$("testBtn").addEventListener("click", () => {
  withButtonBusy(
    $("testBtn"),
    async () => {
      showHint("testResult", "Testing relay…", "", 0);
      const res = await send({
        type: "test_health",
        relayUrl: $("relayUrl").value,
        token: $("token").value,
        room: $("room").value,
      });
      if (res?.ok) {
        showHint(
          "testResult",
          res.body?.connected
            ? "Auth OK — extension is connected to this room."
            : "Auth OK — relay reachable (extension not connected yet).",
          "ok",
          4000
        );
      } else {
        showHint(
          "testResult",
          res?.error || `HTTP ${res?.status}: ${res?.body?.error || "Failed"}`,
          "err",
          5000
        );
      }
    },
    "testResult"
  );
});

// Agent UX panel
$("cursorGlideMs").addEventListener("input", () => {
  const v = Number($("cursorGlideMs").value);
  $("cursorGlideLabel").textContent = v === 0 ? "(instant)" : `(${v} ms)`;
});

$("saveAgentBtn").addEventListener("click", () => {
  withButtonBusy(
    $("saveAgentBtn"),
    async () => {
      const updated = await send({
        type: "save_settings",
        autoGroupTabs: $("autoGroupTabs").checked,
        defaultGroupTitle: $("defaultGroupTitle").value,
        defaultGroupColor: $("defaultGroupColor").value,
        showAgentCursor: $("showAgentCursor").checked,
        hideOverlayInScreenshots: $("hideOverlayInScreenshots").checked,
        cursorGlideMs: Number($("cursorGlideMs").value),
      });
      dirtyPanels.delete("agent");
      renderState(updated, { forceHydrate: true });
      showHint("agentSaved", "Agent UX settings saved.", "ok", 2500);
    },
    "agentSaved"
  );
});

$("clearOverlayBtn").addEventListener("click", () => {
  withButtonBusy(
    $("clearOverlayBtn"),
    async () => {
      await send({ type: "clear_overlay_all" });
      showHint("agentSaved", "Cleared agent cursor overlay from open tabs.", "ok", 2200);
    },
    "agentSaved"
  );
});

// Safety panel
$("saveSafetyBtn").addEventListener("click", () => {
  withButtonBusy(
    $("saveSafetyBtn"),
    async () => {
      const denylist = $("denylist")
        .value.split("\n")
        .map((l) => l.trim())
        .filter(Boolean);
      const updated = await send({
        type: "save_settings",
        denylist,
        allowEval: $("allowEval").checked,
        autoDetachMinutes: $("autoDetach").checked ? preservedAutoDetachMinutes : 0,
      });
      dirtyPanels.delete("safety");
      renderState(updated, { forceHydrate: true });
      showHint("safetySaved", "Safety settings saved.", "ok", 2500);
    },
    "safetySaved"
  );
});

// Activity panel
$("clearLogBtn").addEventListener("click", () => {
  withButtonBusy($("clearLogBtn"), async () => {
    renderState(await send({ type: "clear_log" }));
  });
});

// Share copy buttons
document.querySelectorAll("[data-copy]").forEach((btn) => {
  btn.addEventListener("click", () => {
    withButtonBusy(
      btn,
      async () => {
        const snippets = buildSnippets(currentState?.settings || {});
        const text = snippets[btn.dataset.copy] || "";
        await navigator.clipboard.writeText(text);
        showHint("copyFeedback", `Copied ${btn.dataset.copy.toUpperCase()} snippet to clipboard.`, "ok", 2200);
      },
      "copyFeedback"
    );
  });
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "state_update" && msg.state) {
    renderState(msg.state);
  }
});

send({ type: "get_state" })
  .then((s) => renderState(s, { forceHydrate: true }))
  .catch((err) => {
    const banner = $("errorBanner");
    banner.textContent = String(err?.message || err || "Failed to load extension state.");
    banner.classList.remove("hidden");
  });
