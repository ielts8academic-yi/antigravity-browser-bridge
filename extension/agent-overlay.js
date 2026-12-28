// Self-contained visual Agent Mouse & Focus Overlay helpers injected via chrome.scripting.executeScript.
// IMPORTANT: Every exported function MUST remain standalone (no references to outer module scope)
// because Chromium serializes the function body into the target tab's isolated execution context.

export function overlayShowAction(payload = {}) {
  const HOST_ID = "__ag_agent_overlay_host__";
  const STATE_KEY = "__agAgentOverlayState";

  const {
    kind = "action", // move | click | type | fill | scroll | select | wait | navigate | badge
    label = "Antigravity working…",
    x = null,
    y = null,
    rect = null, // { left, top, width, height }
    button = "left",
    clickCount = 1,
    glideMs = 200,
    idleMs = 8000,
    accentColor = "#3b82f6",
  } = payload || {};

  if (!document.documentElement) return { ok: false, reason: "no_document" };

  let state = window[STATE_KEY];
  let host = document.getElementById(HOST_ID);

  if (!host || !host.shadowRoot || !state) {
    if (host) {
      try {
        host.remove();
      } catch {
        // ignore
      }
    }

    host = document.createElement("div");
    host.id = HOST_ID;
    host.setAttribute("data-ag-overlay", "1");
    host.style.cssText = [
      "position:fixed",
      "inset:0",
      "width:100vw",
      "height:100vh",
      "z-index:2147483647",
      "pointer-events:none",
      "overflow:hidden",
      "contain:layout style",
      "margin:0",
      "padding:0",
      "border:0",
      "background:transparent",
    ].join("!important;") + "!important;";

    const shadow = host.attachShadow({ mode: "open" });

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
                    inset 0 0 24px rgba(59, 130, 246, 0.16);
        opacity: 0.92;
        transition: opacity 180ms ease;
      }
      .ag-focus {
        position: fixed;
        pointer-events: none;
        border: 2px solid var(--ag-accent, #3b82f6);
        background: rgba(59, 130, 246, 0.12);
        border-radius: 6px;
        box-shadow: 0 0 0 3px rgba(59, 130, 246, 0.22);
        opacity: 0;
        transition: left 140ms ease, top 140ms ease, width 140ms ease, height 140ms ease, opacity 140ms ease;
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
        border: 2.5px solid var(--ag-ripple-color, #3b82f6);
        background: rgba(59, 130, 246, 0.22);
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
        background: rgba(15, 17, 21, 0.9);
        color: #e6edf3;
        border: 1px solid rgba(88, 166, 255, 0.45);
        box-shadow: 0 6px 24px rgba(0, 0, 0, 0.36);
        backdrop-filter: blur(8px);
        font-size: 12px;
        font-weight: 500;
        line-height: 1.25;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .ag-dot {
        width: 8px;
        height: 8px;
        border-radius: 999px;
        background: #3fb950;
        flex: 0 0 auto;
        box-shadow: 0 0 0 0 rgba(63, 185, 80, 0.7);
        animation: agPulse 1.4s ease-out infinite;
      }
      @keyframes agPulse {
        0% { box-shadow: 0 0 0 0 rgba(63, 185, 80, 0.65); }
        70% { box-shadow: 0 0 0 7px rgba(63, 185, 80, 0); }
        100% { box-shadow: 0 0 0 0 rgba(63, 185, 80, 0); }
      }
      .ag-pill-text {
        overflow: hidden;
        text-overflow: ellipsis;
      }
      @media (prefers-reduced-motion: reduce) {
        .ag-cursor, .ag-focus, .ag-root { transition: none !important; }
        .ag-ripple, .ag-dot { animation: none !important; }
      }
    `;

    const root = document.createElement("div");
    root.className = "ag-root";
    root.style.setProperty("--ag-accent", accentColor);

    const frame = document.createElement("div");
    frame.className = "ag-frame";

    const focusBox = document.createElement("div");
    focusBox.className = "ag-focus";

    const cursor = document.createElement("div");
    cursor.className = "ag-cursor";
    cursor.innerHTML = `
      <svg class="ag-cursor-svg" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
        <path d="M3 2.5L19.5 11.2L12.1 13.1L9.6 20.5L3 2.5Z" fill="#3B82F6" stroke="#FFFFFF" stroke-width="1.8" stroke-linejoin="round"/>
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

    state = {
      host,
      root,
      focusBox,
      cursor,
      pillText: pill.querySelector(".ag-pill-text"),
      lastX: Math.round(window.innerWidth * 0.5),
      lastY: Math.round(window.innerHeight * 0.5),
      hasPositioned: false,
      idleTimer: null,
      fadeTimer: null,
      clickTimer: null,
    };
    window[STATE_KEY] = state;
  }

  // Restore visibility if previously hidden or fading
  if (state.idleTimer) clearTimeout(state.idleTimer);
  if (state.fadeTimer) clearTimeout(state.fadeTimer);
  state.host.style.removeProperty("display");
  state.host.style.removeProperty("visibility");
  state.root.classList.remove("ag-fading");
  state.root.style.setProperty("--ag-accent", accentColor);

  // Update floating pill text
  state.pillText.textContent = String(label || "Antigravity working…").slice(0, 96);

  // Update element focus highlight box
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
    state.focusBox.style.left = `${Math.round(rect.left - pad)}px`;
    state.focusBox.style.top = `${Math.round(rect.top - pad)}px`;
    state.focusBox.style.width = `${Math.round(rect.width + pad * 2)}px`;
    state.focusBox.style.height = `${Math.round(rect.height + pad * 2)}px`;
    state.focusBox.classList.add("ag-visible");
  } else if (kind !== "click") {
    state.focusBox.classList.remove("ag-visible");
  }

  // Move cursor smoothly to (x, y)
  const hasCoords = typeof x === "number" && typeof y === "number" && Number.isFinite(x) && Number.isFinite(y);
  const clampedGlide = Math.min(Math.max(Number(glideMs) || 0, 0), 500);

  if (hasCoords) {
    if (!state.hasPositioned) {
      // Start near viewport center-top on very first appearance so the glide feels natural
      const startX = Math.max(24, Math.min(window.innerWidth - 24, state.lastX));
      const startY = Math.max(24, Math.min(window.innerHeight - 24, state.lastY));
      state.cursor.style.transition = "none";
      state.cursor.style.transform = `translate3d(${startX}px, ${startY}px, 0)`;
      state.cursor.classList.add("ag-visible");
      // Force layout flush before animating to destination
      void state.cursor.getBoundingClientRect();
      state.hasPositioned = true;
    }

    state.cursor.style.transition =
      clampedGlide > 0
        ? `transform ${clampedGlide}ms cubic-bezier(0.22, 1, 0.36, 1), opacity 140ms ease`
        : "opacity 140ms ease";
    state.cursor.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
    state.cursor.classList.add("ag-visible");
    state.lastX = x;
    state.lastY = y;
  }

  // Click ripple + cursor press feedback
  if (kind === "click" && hasCoords) {
    state.cursor.classList.add("ag-clicking");
    if (state.clickTimer) clearTimeout(state.clickTimer);
    state.clickTimer = setTimeout(() => {
      state.cursor.classList.remove("ag-clicking");
    }, 150);

    const rippleColor =
      button === "right" ? "#a855f7" : clickCount >= 2 ? "#f59e0b" : accentColor;
    const rings = Math.min(Math.max(Number(clickCount) || 1, 1), 2);
    for (let r = 0; r < rings; r++) {
      setTimeout(() => {
        const ripple = document.createElement("div");
        ripple.className = "ag-ripple";
        ripple.style.left = `${Math.round(x)}px`;
        ripple.style.top = `${Math.round(y)}px`;
        ripple.style.setProperty("--ag-ripple-color", rippleColor);
        state.root.appendChild(ripple);
        setTimeout(() => {
          try {
            ripple.remove();
          } catch {
            // ignore
          }
        }, 500);
      }, r * 110);
    }
  }

  // Auto-fade cleanly after inactivity so overlay never lingers indefinitely
  const effectiveIdle = Math.min(Math.max(Number(idleMs) || 8000, 1500), 60000);
  state.idleTimer = setTimeout(() => {
    state.root.classList.add("ag-fading");
    state.fadeTimer = setTimeout(() => {
      try {
        state.host.remove();
      } catch {
        // ignore
      }
      if (window[STATE_KEY] === state) {
        delete window[STATE_KEY];
      }
    }, 220);
  }, effectiveIdle);

  return { ok: true, x: state.lastX, y: state.lastY };
}

export async function overlaySetHidden(hidden = true) {
  const HOST_ID = "__ag_agent_overlay_host__";
  const host = document.getElementById(HOST_ID);
  if (!host) return { ok: true, existed: false };

  if (hidden) {
    host.style.setProperty("display", "none", "important");
    host.style.setProperty("visibility", "hidden", "important");
    // Wait two animation frames so compositor paints the hidden state before screenshot capture
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve))
    );
  } else {
    host.style.removeProperty("display");
    host.style.removeProperty("visibility");
  }
  return { ok: true, existed: true, hidden: Boolean(hidden) };
}

export function overlayClear() {
  const HOST_ID = "__ag_agent_overlay_host__";
  const STATE_KEY = "__agAgentOverlayState";
  const state = window[STATE_KEY];
  if (state) {
    if (state.idleTimer) clearTimeout(state.idleTimer);
    if (state.fadeTimer) clearTimeout(state.fadeTimer);
    if (state.clickTimer) clearTimeout(state.clickTimer);
    delete window[STATE_KEY];
  }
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
