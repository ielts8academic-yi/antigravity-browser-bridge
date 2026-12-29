const $ = (id) => document.getElementById(id);

const STATUS_LABELS = {
  connected: "Connected",
  connecting: "Connecting…",
  paused: "Paused",
  auth_error: "Auth Error",
  error: "Error",
  disconnected: "Offline",
};

let currentState = null;

function send(msg) {
  return chrome.runtime.sendMessage(msg);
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

function renderState(state) {
  if (!state) return;
  currentState = state;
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

  if (document.activeElement !== $("relayUrl")) $("relayUrl").value = s.relayUrl || "";
  if ("token" in s && document.activeElement !== $("token")) $("token").value = s.token || "";
  if (document.activeElement !== $("room")) $("room").value = s.room || "default";
  if (document.activeElement !== $("denylist")) {
    $("denylist").value = (s.denylist || []).join("\n");
  }
  $("allowEval").checked = Boolean(s.allowEval);
  $("autoDetach").checked = Number(s.autoDetachMinutes) > 0;

  // Agent UX settings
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

  // Activity log
  const list = $("activityList");
  const log = s.log || [];
  if (log.length === 0) {
    list.innerHTML = `<p class="empty">No commands yet.</p>`;
  } else {
    list.innerHTML = log
      .map((entry) => {
        const time = new Date(entry.ts).toLocaleTimeString([], { hour12: false });
        const cls = entry.ok ? "log-ok" : "log-err";
        const meta = entry.error ? `Error: ${escapeHtml(entry.error)}` : escapeHtml(entry.target || "—");
        return `
          <div class="log-item">
            <div class="log-top">
              <span class="log-action ${cls}">${escapeHtml(entry.action)}</span>
              <span style="color:#8b949e;font-size:10.5px">${time} · ${entry.ms ?? 0}ms</span>
            </div>
            <div class="log-meta">${meta}</div>
          </div>`;
      })
      .join("");
  }

  // Share snippets
  const snippets = buildSnippets(s);
  $("mcpSnippet").textContent = snippets.mcp;
  $("envSnippet").textContent = snippets.env;
  $("curlSnippet").textContent = snippets.curl;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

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
$("connectToggleBtn").addEventListener("click", async () => {
  if (currentState?.settings?.enabled) {
    renderState(await send({ type: "disconnect" }));
  } else {
    renderState(
      await send({
        type: "save_and_connect",
        relayUrl: $("relayUrl").value,
        token: $("token").value,
        room: $("room").value,
      })
    );
  }
});

$("pauseBtn").addEventListener("click", async () => {
  renderState(await send({ type: "toggle_pause" }));
});

$("detachBtn").addEventListener("click", async () => {
  await send({ type: "detach_all" });
});

$("followAgentBtn").addEventListener("click", async () => {
  renderState(await send({ type: "toggle_follow_agent" }));
});

$("ungroupBtn").addEventListener("click", async () => {
  const res = await send({ type: "ungroup_agent_tabs" });
  const btn = $("ungroupBtn");
  const orig = btn.textContent;
  btn.textContent = res?.ungrouped ? `Ungrouped (${res.ungrouped})` : "No agent groups";
  setTimeout(() => (btn.textContent = orig), 1800);
});

// Setup panel
$("toggleTokenBtn").addEventListener("click", () => {
  const input = $("token");
  const isPass = input.type === "password";
  input.type = isPass ? "text" : "password";
  $("toggleTokenBtn").textContent = isPass ? "Hide" : "Show";
});

$("saveConnectBtn").addEventListener("click", async () => {
  $("testResult").textContent = "";
  renderState(
    await send({
      type: "save_and_connect",
      relayUrl: $("relayUrl").value,
      token: $("token").value,
      room: $("room").value,
    })
  );
});

$("testBtn").addEventListener("click", async () => {
  const out = $("testResult");
  out.className = "hint";
  out.textContent = "Testing relay…";
  const res = await send({
    type: "test_health",
    relayUrl: $("relayUrl").value,
    token: $("token").value,
    room: $("room").value,
  });
  if (res?.ok) {
    out.className = "hint ok";
    out.textContent = res.body?.connected
      ? "Auth OK — extension is connected to this room."
      : "Auth OK — relay reachable (extension not connected yet).";
  } else {
    out.className = "hint err";
    out.textContent = res?.error || `HTTP ${res?.status}: ${res?.body?.error || "Failed"}`;
  }
});

// Agent UX panel
$("cursorGlideMs").addEventListener("input", () => {
  const v = Number($("cursorGlideMs").value);
  $("cursorGlideLabel").textContent = v === 0 ? "(instant)" : `(${v} ms)`;
});

$("saveAgentBtn").addEventListener("click", async () => {
  renderState(
    await send({
      type: "save_settings",
      autoGroupTabs: $("autoGroupTabs").checked,
      defaultGroupTitle: $("defaultGroupTitle").value,
      defaultGroupColor: $("defaultGroupColor").value,
      showAgentCursor: $("showAgentCursor").checked,
      hideOverlayInScreenshots: $("hideOverlayInScreenshots").checked,
      cursorGlideMs: Number($("cursorGlideMs").value),
    })
  );
  const hint = $("agentSaved");
  hint.className = "hint ok";
  hint.textContent = "Agent UX settings saved.";
  setTimeout(() => (hint.textContent = ""), 2500);
});

$("clearOverlayBtn").addEventListener("click", async () => {
  await send({ type: "clear_overlay_all" });
  const hint = $("agentSaved");
  hint.className = "hint ok";
  hint.textContent = "Cleared agent cursor overlay from open tabs.";
  setTimeout(() => (hint.textContent = ""), 2200);
});

// Safety panel
$("saveSafetyBtn").addEventListener("click", async () => {
  const denylist = $("denylist")
    .value.split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  renderState(
    await send({
      type: "save_settings",
      denylist,
      allowEval: $("allowEval").checked,
      autoDetachMinutes: $("autoDetach").checked ? 2 : 0,
    })
  );
  const hint = $("safetySaved");
  hint.className = "hint ok";
  hint.textContent = "Safety settings saved.";
  setTimeout(() => (hint.textContent = ""), 2500);
});

// Activity panel
$("clearLogBtn").addEventListener("click", async () => {
  renderState(await send({ type: "clear_log" }));
});

// Share copy buttons
document.querySelectorAll("[data-copy]").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const snippets = buildSnippets(currentState?.settings || {});
    const text = snippets[btn.dataset.copy] || "";
    await navigator.clipboard.writeText(text);
    const fb = $("copyFeedback");
    fb.className = "hint ok";
    fb.textContent = `Copied ${btn.dataset.copy.toUpperCase()} snippet to clipboard.`;
    setTimeout(() => (fb.textContent = ""), 2200);
  });
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "state_update" && msg.state) {
    renderState(msg.state);
  }
});

send({ type: "get_state" }).then(renderState);
