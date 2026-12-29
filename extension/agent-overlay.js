// Self-contained visual Agent Mouse & Focus Overlay helpers injected via chrome.scripting.executeScript.
// IMPORTANT: Every exported function MUST remain standalone (no references to outer module scope)
// because Chromium serializes the function body into the target tab's isolated execution context.

export function overlayShowAction(payload = {}) {
  const HOST_ID = "__ag_agent_overlay_host__";
  const STATE_KEY = "__agAgentOverlayState";
  const DISPATCH_KEY = "__agOverlayDispatch";

  if (!document.documentElement) return { ok: false, reason: "no_document" };

  let state = window[STATE_KEY];
  let host = document.getElementById(HOST_ID);

  if (!host || !state || state.host !== host || typeof window[DISPATCH_KEY] !== "function") {
    if (host) {
      try {
        host.remove();
      } catch {
        // ignore
      }
    }

    const initialAccent = (payload && payload.accentColor) || "#3b82f6";

    host = document.createElement("div");
    host.id = HOST_ID;
    host.setAttribute("data-ag-overlay", "1");
    host.style.cssText = [
      "position:fixed",
      "inset:0",
      "z-index:2147483647",
      "pointer-events:none",
      "overflow:hidden",
      "contain:layout style",
      "margin:0",
      "padding:0",
      "border:0",
      "background:transparent",
    ].join("!important;") + "!important;";

    const shadow = host.attachShadow({ mode: "closed" });

    const style = document.createElement("style");
    style.textContent = `
      :host { all: initial; }
      .ag-root {
        position: fixed;
        inset: 0;
        pointer-events: none;
        font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        opacity: 1;
        transition: opacity 180ms ease;
      }
      .ag-root.ag-fading {
        opacity: 0;
      }
      .ag-frame {
        position: fixed;
        inset: 0;
        pointer-events: none;
        box-shadow: inset 0 0 0 2.5px var(--ag-accent, #3b82f6),
                    inset 0 0 24px color-mix(in srgb, var(--ag-accent, #3b82f6) 16%, transparent);
        opacity: 0.92;
        transition: opacity 180ms ease;
      }
      .ag-focus {
        position: fixed;
        left: 0;
        top: 0;
        pointer-events: none;
        border: 2px solid var(--ag-accent, #3b82f6);
        background: color-mix(in srgb, var(--ag-accent, #3b82f6) 12%, transparent);
        border-radius: 6px;
        box-shadow: 0 0 0 3px color-mix(in srgb, var(--ag-accent, #3b82f6) 22%, transparent);
        opacity: 0;
        transform: translate3d(-9999px, -9999px, 0);
        transition: opacity 120ms ease;
        box-sizing: border-box;
      }
      .ag-focus.ag-visible {
        opacity: 1;
      }
      .ag-cursor {
        position: fixed;
        left: 0;
        top: 0;
        pointer-events: none;
        will-change: transform, opacity;
        opacity: 0;
        transform: translate3d(-120px, -120px, 0);
        transition: transform 200ms cubic-bezier(0.22, 1, 0.36, 1), opacity 140ms ease;
        filter: drop-shadow(0 3px 6px rgba(0, 0, 0, 0.42));
      }
      .ag-cursor.ag-visible {
        opacity: 1;
      }
      .ag-cursor-svg {
        display: block;
        width: 24px;
        height: 24px;
        transform-origin: 2px 2px;
        transition: transform 90ms ease;
      }
      .ag-cursor.ag-clicking .ag-cursor-svg {
        transform: scale(0.84);
      }
      .ag-cursor-tag {
        position: absolute;
        left: 16px;
        top: 18px;
        background: var(--ag-accent, #3b82f6);
        color: #ffffff;
        font-size: 10.5px;
        font-weight: 600;
        letter-spacing: 0.01em;
        line-height: 1;
        padding: 4px 7px;
        border-radius: 999px;
        white-space: nowrap;
        box-shadow: 0 2px 8px rgba(0, 0, 0, 0.32);
      }
      .ag-ripple {
        position: fixed;
        width: 14px;
        height: 14px;
        margin-left: -7px;
        margin-top: -7px;
        border-radius: 999px;
        border: 2.5px solid var(--ag-ripple-color, var(--ag-accent, #3b82f6));
        background: color-mix(in srgb, var(--ag-ripple-color, var(--ag-accent, #3b82f6)) 22%, transparent);
        pointer-events: none;
        animation: agRipplePop 460ms cubic-bezier(0.16, 1, 0.3, 1) forwards;
      }
      @keyframes agRipplePop {
        0% { transform: scale(0.45); opacity: 0.95; }
        100% { transform: scale(3.1); opacity: 0; }
      }
      .ag-pill {
        position: fixed;
        left: 50%;
        bottom: 18px;
        transform: translateX(-50%);
        display: inline-flex;
        align-items: center;
        gap: 8px;
        max-width: min(440px, calc(100vw - 32px));
        padding: 7px 13px;
        border-radius: 999px;
        background: rgba(15, 17, 21, 0.94);
        color: #e6edf3;
        border: 1px solid color-mix(in srgb, var(--ag-accent, #3b82f6) 45%, transparent);
        box-shadow: 0 6px 24px rgba(0, 0, 0, 0.36);
        font-size: 12px;
        font-weight: 500;
        line-height: 1.25;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .ag-dot {
        position: relative;
        width: 8px;
        height: 8px;
        border-radius: 999px;
        background: #3fb950;
        flex: 0 0 auto;
      }
      .ag-dot::after {
        content: "";
        position: absolute;
        inset: 0;
        border-radius: 999px;
        background: rgba(63, 185, 80, 0.55);
        will-change: transform, opacity;
        animation: agPulse 1.4s ease-out infinite;
      }
      @keyframes agPulse {
        0% { transform: scale(1); opacity: 0.75; }
        70% { transform: scale(2.6); opacity: 0; }
        100% { transform: scale(2.6); opacity: 0; }
      }
      .ag-pill-text {
        overflow: hidden;
        text-overflow: ellipsis;
      }
      @media (prefers-reduced-motion: reduce) {
        .ag-cursor, .ag-focus, .ag-root { transition: none !important; }
        .ag-ripple, .ag-dot::after { animation: none !important; }
        .ag-dot::after { opacity: 0 !important; }
      }
    `;

    const root = document.createElement("div");
    root.className = "ag-root";
    root.style.setProperty("--ag-accent", initialAccent);

    const frame = document.createElement("div");
    frame.className = "ag-frame";

    const focusBox = document.createElement("div");
    focusBox.className = "ag-focus";

    const cursor = document.createElement("div");
    cursor.className = "ag-cursor";
    cursor.innerHTML = `
      <svg class="ag-cursor-svg" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
        <path d="M3 2.5L19.5 11.2L12.1 13.1L9.6 20.5L3 2.5Z" fill="var(--ag-accent, #3B82F6)" stroke="#FFFFFF" stroke-width="1.8" stroke-linejoin="round"/>
      </svg>
      <span class="ag-cursor-tag">Antigravity</span>
    `;

    const pill = document.createElement("div");
    pill.className = "ag-pill";
    pill.innerHTML = `<span class="ag-dot"></span><span class="ag-pill-text"></span>`;

    root.appendChild(frame);
    root.appendChild(focusBox);
    root.appendChild(cursor);
    root.appendChild(pill);
    shadow.appendChild(style);
    shadow.appendChild(root);

    document.documentElement.appendChild(host);

    const clearEffectTimers = (s) => {
      if (s.clickTimer) {
        clearTimeout(s.clickTimer);
        s.clickTimer = null;
      }
      if (s.actionDelayTimer) {
        clearTimeout(s.actionDelayTimer);
        s.actionDelayTimer = null;
      }
      if (s.firstDrawRaf !== null && s.firstDrawRaf !== undefined) {
        if (typeof cancelAnimationFrame === "function") {
          try {
            cancelAnimationFrame(s.firstDrawRaf);
          } catch {
            // ignore
          }
        }
        s.firstDrawRaf = null;
      }
      if (s.rippleTimers) {
        for (const id of s.rippleTimers) clearTimeout(id);
        s.rippleTimers.clear();
      }
    };

    const scheduleIdle = (s, ms) => {
      if (s.idleTimer) clearTimeout(s.idleTimer);
      if (s.fadeTimer) clearTimeout(s.fadeTimer);
      s.idleTimer = null;
      s.fadeTimer = null;
      s.root.classList.remove("ag-fading");
      const effectiveIdle = Math.min(Math.max(Number(ms) || 8000, 1500), 60000);
      s.lastIdleMs = effectiveIdle;
      s.idleExpiresAt = Date.now() + effectiveIdle;
      s.pausedRemainingMs = null;
      s.idleTimer = setTimeout(() => {
        s.idleTimer = null;
        s.idleExpiresAt = 0;
        if (s.hiddenForScreenshot) {
          return;
        }
        s.root.classList.add("ag-fading");
        s.fadeTimer = setTimeout(() => {
          s.fadeTimer = null;
          clearEffectTimers(s);
          try {
            s.host.remove();
          } catch {
            // ignore
          }
          if (window[STATE_KEY] === s) {
            delete window[STATE_KEY];
            delete window[DISPATCH_KEY];
          }
        }, 220);
      }, effectiveIdle);
    };

    const triggerClickFeedback = (s, rx, ry, button, clickCount, accentColor) => {
      s.cursor.classList.add("ag-clicking");
      if (s.clickTimer) clearTimeout(s.clickTimer);
      s.clickTimer = setTimeout(() => {
        s.clickTimer = null;
        s.cursor.classList.remove("ag-clicking");
      }, 150);

      const rippleColor =
        button === "right" ? "#a855f7" : clickCount >= 2 ? "#f59e0b" : accentColor;
      const rings = Math.min(Math.max(Number(clickCount) || 1, 1), 2);
      for (let r = 0; r < rings; r++) {
        const spawnTimer = setTimeout(() => {
          s.rippleTimers.delete(spawnTimer);
          const ripple = document.createElement("div");
          ripple.className = "ag-ripple";
          ripple.style.left = `${Math.round(rx)}px`;
          ripple.style.top = `${Math.round(ry)}px`;
          ripple.style.setProperty("--ag-ripple-color", rippleColor);
          s.root.appendChild(ripple);
          const removeTimer = setTimeout(() => {
            s.rippleTimers.delete(removeTimer);
            try {
              ripple.remove();
            } catch {
              // ignore
            }
          }, 500);
          s.rippleTimers.add(removeTimer);
        }, r * 110);
        s.rippleTimers.add(spawnTimer);
      }
    };

    state = {
      host,
      shadow,
      root,
      focusBox,
      cursor,
      pillText: pill.querySelector(".ag-pill-text"),
      lastX: Math.round(window.innerWidth * 0.5),
      lastY: Math.round(window.innerHeight * 0.5),
      hasPositioned: false,
      hiddenForScreenshot: false,
      lastIdleMs: 8000,
      idleExpiresAt: 0,
      pausedRemainingMs: null,
      idleTimer: null,
      fadeTimer: null,
      clickTimer: null,
      actionDelayTimer: null,
      firstDrawRaf: null,
      rippleTimers: new Set(),
      scheduleIdle: (ms) => scheduleIdle(state, ms),
    };
    window[STATE_KEY] = state;

    window[DISPATCH_KEY] = (p = {}) => {
      const s = window[STATE_KEY];
      if (!s || !s.host || !s.host.isConnected) {
        return { ok: false, needsBootstrap: true };
      }

      const {
        kind = "action", // move | click | move_and_click | type | fill | scroll | select | wait | navigate | badge
        label = "Antigravity working…",
        x = null,
        y = null,
        rect = null,
        button = "left",
        clickCount = 1,
        glideMs = 200,
        idleMs = 8000,
        accentColor = "#3b82f6",
      } = p || {};

      // Restore visibility if previously hidden or fading
      if (s.idleTimer) clearTimeout(s.idleTimer);
      if (s.fadeTimer) clearTimeout(s.fadeTimer);
      s.idleTimer = null;
      s.fadeTimer = null;
      if (s.actionDelayTimer) {
        clearTimeout(s.actionDelayTimer);
        s.actionDelayTimer = null;
      }
      if (s.firstDrawRaf !== null && s.firstDrawRaf !== undefined) {
        if (typeof cancelAnimationFrame === "function") {
          try {
            cancelAnimationFrame(s.firstDrawRaf);
          } catch {
            // ignore
          }
        }
        s.firstDrawRaf = null;
      }
      s.hiddenForScreenshot = false;
      s.pausedRemainingMs = null;
      s.host.style.removeProperty("display");
      s.host.style.removeProperty("visibility");
      s.root.classList.remove("ag-fading");
      s.root.style.setProperty("--ag-accent", accentColor);

      // Update floating pill text
      s.pillText.textContent = String(label || "Antigravity working…").slice(0, 96);

      // Update element focus highlight box via transform (zero layout transition)
      if (
        rect &&
        typeof rect.left === "number" &&
        typeof rect.top === "number" &&
        typeof rect.width === "number" &&
        typeof rect.height === "number" &&
        rect.width > 0 &&
        rect.height > 0
      ) {
        const pad = 3;
        s.focusBox.style.transform = `translate3d(${Math.round(rect.left - pad)}px, ${Math.round(rect.top - pad)}px, 0)`;
        s.focusBox.style.width = `${Math.round(rect.width + pad * 2)}px`;
        s.focusBox.style.height = `${Math.round(rect.height + pad * 2)}px`;
        s.focusBox.classList.add("ag-visible");
      } else if (kind !== "click") {
        s.focusBox.classList.remove("ag-visible");
      }

      // Move cursor smoothly to (x, y) without synchronous layout reflow on first draw
      const hasCoords =
        typeof x === "number" && typeof y === "number" && Number.isFinite(x) && Number.isFinite(y);
      const clampedGlide = Math.min(Math.max(Number(glideMs) || 0, 0), 500);
      const isHiddenTab = Boolean(document.hidden || document.visibilityState !== "visible");

      if (hasCoords) {
        if (!s.hasPositioned) {
          s.hasPositioned = true;
          if (clampedGlide === 0 || isHiddenTab) {
            s.cursor.style.transition = "none";
            s.cursor.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
            s.cursor.classList.add("ag-visible");
          } else {
            const startX = Math.max(24, Math.min(window.innerWidth - 24, s.lastX));
            const startY = Math.max(24, Math.min(window.innerHeight - 24, s.lastY));
            s.cursor.style.transition = "none";
            s.cursor.style.transform = `translate3d(${startX}px, ${startY}px, 0)`;
            s.cursor.classList.add("ag-visible");
            const applyDest = () => {
              s.firstDrawRaf = null;
              if (!s.host || !s.host.isConnected) return;
              s.cursor.style.transition = `transform ${clampedGlide}ms cubic-bezier(0.22, 1, 0.36, 1), opacity 140ms ease`;
              s.cursor.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
              s.cursor.classList.add("ag-visible");
            };
            if (typeof requestAnimationFrame === "function") {
              s.firstDrawRaf = requestAnimationFrame(applyDest);
            } else {
              applyDest();
            }
          }
        } else {
          s.cursor.style.transition =
            clampedGlide > 0 && !isHiddenTab
              ? `transform ${clampedGlide}ms cubic-bezier(0.22, 1, 0.36, 1), opacity 140ms ease`
              : "opacity 140ms ease";
          s.cursor.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
          s.cursor.classList.add("ag-visible");
        }
        s.lastX = x;
        s.lastY = y;
      }

      // Click ripple + cursor press feedback (immediate for "click", deferred by glide for "move_and_click")
      if (hasCoords && kind === "click") {
        triggerClickFeedback(s, x, y, button, clickCount, accentColor);
      } else if (hasCoords && kind === "move_and_click") {
        if (clampedGlide > 0) {
          s.actionDelayTimer = setTimeout(() => {
            s.actionDelayTimer = null;
            triggerClickFeedback(s, x, y, button, clickCount, accentColor);
          }, clampedGlide);
        } else {
          triggerClickFeedback(s, x, y, button, clickCount, accentColor);
        }
      }

      // Auto-fade cleanly after inactivity so overlay never lingers indefinitely
      scheduleIdle(s, idleMs);

      return { ok: true, x: s.lastX, y: s.lastY };
    };
  }

  return window[DISPATCH_KEY](payload);
}

// Tiny fast-path dispatcher (< 250 bytes) injected once overlay is bootstrapped in a tab
export function overlayDispatch(payload = {}) {
  if (typeof window.__agOverlayDispatch !== "function") {
    return { ok: false, needsBootstrap: true };
  }
  return window.__agOverlayDispatch(payload);
}

export async function overlaySetHidden(hidden = true) {
  const HOST_ID = "__ag_agent_overlay_host__";
  const STATE_KEY = "__agAgentOverlayState";
  const host = document.getElementById(HOST_ID);
  if (!host) return { ok: true, existed: false, hidden: false };

  const state = window[STATE_KEY];
  if (hidden) {
    if (state) {
      state.hiddenForScreenshot = true;
      if (state.idleExpiresAt > 0) {
        state.pausedRemainingMs = Math.max(1500, state.idleExpiresAt - Date.now());
        state.idleExpiresAt = 0;
      } else if (!state.pausedRemainingMs) {
        state.pausedRemainingMs = state.lastIdleMs || 4000;
      }
      if (state.idleTimer) {
        clearTimeout(state.idleTimer);
        state.idleTimer = null;
      }
      if (state.fadeTimer) {
        clearTimeout(state.fadeTimer);
        state.fadeTimer = null;
      }
      state.root?.classList?.remove("ag-fading");
    }
    host.style.setProperty("display", "none", "important");
    host.style.setProperty("visibility", "hidden", "important");

    // Background / minimized / occluded tabs pause requestAnimationFrame indefinitely.
    // Force style flush and return immediately so CDP Page.captureScreenshot never hangs.
    if (document.hidden || document.visibilityState !== "visible") {
      void host.offsetHeight;
      return { ok: true, existed: true, hidden: true, fastPath: "hidden_tab" };
    }

    // On visible tabs, wait up to 2 animation frames, bounded by an 80ms safety cap
    // in case the window becomes occluded or throttled mid-wait.
    await new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(fallbackTimer);
        resolve();
      };
      const fallbackTimer = setTimeout(done, 80);
      try {
        requestAnimationFrame(() => {
          if (settled) return;
          requestAnimationFrame(done);
        });
      } catch {
        done();
      }
    });
    return { ok: true, existed: true, hidden: true, fastPath: "raf_bounded" };
  }

  host.style.removeProperty("display");
  host.style.removeProperty("visibility");
  if (state) {
    state.hiddenForScreenshot = false;
    if (typeof state.scheduleIdle === "function") {
      state.scheduleIdle(state.pausedRemainingMs || state.lastIdleMs || 4000);
    }
  }
  return { ok: true, existed: true, hidden: false };
}

export function overlayClear() {
  const HOST_ID = "__ag_agent_overlay_host__";
  const STATE_KEY = "__agAgentOverlayState";
  const DISPATCH_KEY = "__agOverlayDispatch";
  const state = window[STATE_KEY];
  if (state) {
    if (state.idleTimer) clearTimeout(state.idleTimer);
    if (state.fadeTimer) clearTimeout(state.fadeTimer);
    if (state.clickTimer) clearTimeout(state.clickTimer);
    if (state.actionDelayTimer) clearTimeout(state.actionDelayTimer);
    if (state.firstDrawRaf !== null && state.firstDrawRaf !== undefined) {
      if (typeof cancelAnimationFrame === "function") {
        try {
          cancelAnimationFrame(state.firstDrawRaf);
        } catch {
          // ignore
        }
      }
      state.firstDrawRaf = null;
    }
    if (state.rippleTimers) {
      for (const id of state.rippleTimers) clearTimeout(id);
      if (typeof state.rippleTimers.clear === "function") state.rippleTimers.clear();
    }
    delete window[STATE_KEY];
  }
  delete window[DISPATCH_KEY];
  const host = document.getElementById(HOST_ID);
  if (host) {
    try {
      host.remove();
    } catch {
      // ignore
    }
    return { cleared: true };
  }
  return { cleared: false };
}
