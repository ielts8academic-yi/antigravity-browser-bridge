// Zero-build isolated-world DOM traversal helpers injected on demand via
// chrome.scripting.executeScript({ target: { tabId }, files: ["page-helpers.js"] }).
// Strictly lives in the extension's isolated world (invisible to page scripts).
(() => {
  const VERSION = 1;
  if (window.__agPageHelpersVersion === VERSION && window.__agPageHelpers) {
    return;
  }

  const OVERLAY_HOST_ID = "__ag_agent_overlay_host__";

  function safeQueryOne(root, selector) {
    try {
      return { ok: true, el: root.querySelector(selector) };
    } catch (err) {
      return {
        ok: false,
        el: null,
        error: `Invalid CSS selector "${selector}": ${err?.message || err}`,
      };
    }
  }

  function safeQueryAll(root, selector) {
    try {
      return { ok: true, list: root.querySelectorAll(selector) };
    } catch (err) {
      return {
        ok: false,
        list: [],
        error: `Invalid CSS selector "${selector}": ${err?.message || err}`,
      };
    }
  }

  function getFrameOffset(frameEl) {
    try {
      const r = frameEl.getBoundingClientRect();
      const parentWin = frameEl.ownerDocument?.defaultView || window;
      const cs =
        typeof parentWin?.getComputedStyle === "function"
          ? parentWin.getComputedStyle(frameEl)
          : null;
      return {
        dx: r.left + (parseFloat(cs?.borderLeftWidth) || 0) + (parseFloat(cs?.paddingLeft) || 0),
        dy: r.top + (parseFloat(cs?.borderTopWidth) || 0) + (parseFloat(cs?.paddingTop) || 0),
      };
    } catch {
      return { dx: 0, dy: 0 };
    }
  }

  function discoverDom(startRoot = document, { includeIframes = true, maxDepth = 4 } = {}) {
    const roots = []; // { root, offsetX, offsetY, inFrame }
    const crossOriginFrames = []; // [{ src }]
    const seen = new Set();

    const visit = (root, offsetX, offsetY, depth, inFrame) => {
      if (!root || seen.has(root) || depth > maxDepth) return;
      seen.add(root);
      roots.push({ root, offsetX, offsetY, inFrame });

      if (!root.querySelectorAll) return;
      const all = root.querySelectorAll("*");
      for (let i = 0; i < all.length; i++) {
        const node = all[i];
        if (!node || node.id === OVERLAY_HOST_ID) continue;
        if (node.shadowRoot) {
          visit(node.shadowRoot, offsetX, offsetY, depth + 1, inFrame);
        }
        if (includeIframes && node.tagName === "IFRAME") {
          let childDoc = null;
          let isCrossOrigin = false;
          try {
            childDoc = node.contentDocument;
            if (!childDoc || !childDoc.documentElement) {
              const rawSrc = node.getAttribute?.("src") || node.src || "";
              if (rawSrc && /^https?:\/\//i.test(rawSrc) && window.location?.origin) {
                try {
                  if (new URL(rawSrc, window.location.href).origin !== window.location.origin) {
                    isCrossOrigin = true;
                  }
                } catch {
                  // ignore invalid URL
                }
              }
            }
          } catch {
            isCrossOrigin = true;
          }

          if (childDoc && childDoc.documentElement) {
            const { dx, dy } = getFrameOffset(node);
            visit(childDoc, offsetX + dx, offsetY + dy, depth + 1, true);
          } else if (isCrossOrigin && crossOriginFrames.length < 10) {
            const rawSrc = node.getAttribute?.("src") || node.src || "";
            if (rawSrc) {
              try {
                crossOriginFrames.push({ src: new URL(rawSrc, window.location?.href).href });
              } catch {
                crossOriginFrames.push({ src: rawSrc });
              }
            }
          }
        }
      }
    };

    visit(startRoot, 0, 0, 0, false);
    return { roots, crossOriginFrames };
  }

  function collectRoots(startRoot = document, opts = {}) {
    return discoverDom(startRoot, opts).roots;
  }

  function queryOneDeep(selector, opts = {}) {
    const direct = safeQueryOne(document, selector);
    if (!direct.ok) {
      return { el: null, offsetX: 0, offsetY: 0, inFrame: false, error: direct.error };
    }
    if (direct.el) {
      return { el: direct.el, offsetX: 0, offsetY: 0, inFrame: false, error: null };
    }

    const roots = collectRoots(document, opts);
    for (let i = 1; i < roots.length; i++) {
      const entry = roots[i];
      const hit = safeQueryOne(entry.root, selector);
      if (!hit.ok) {
        return { el: null, offsetX: 0, offsetY: 0, inFrame: false, error: hit.error };
      }
      if (hit.el) {
        return {
          el: hit.el,
          offsetX: entry.offsetX,
          offsetY: entry.offsetY,
          inFrame: Boolean(entry.inFrame),
          error: null,
        };
      }
    }
    return { el: null, offsetX: 0, offsetY: 0, inFrame: false, error: null };
  }

  function getVisibleRect(el, offsetX = 0, offsetY = 0) {
    if (!el || el.hidden) return null;
    if (el.style && (el.style.display === "none" || el.style.visibility === "hidden")) return null;
    const hasElCheckVisibility = typeof el.checkVisibility === "function";
    if (hasElCheckVisibility) {
      try {
        if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return null;
      } catch {
        // fall through to getBoundingClientRect / getComputedStyle
      }
    }
    const rect = el.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return null;
    if (!hasElCheckVisibility) {
      const win = el.ownerDocument?.defaultView || window;
      if (typeof win?.getComputedStyle === "function") {
        const style = win.getComputedStyle(el);
        if (
          style &&
          (style.visibility === "hidden" ||
            style.display === "none" ||
            parseFloat(style.opacity) === 0)
        ) {
          return null;
        }
      }
    }
    return {
      left: rect.left + offsetX,
      top: rect.top + offsetY,
      right: rect.right + offsetX,
      bottom: rect.bottom + offsetY,
      width: rect.width,
      height: rect.height,
    };
  }

  function unwrapRef(ref) {
    if (!ref || !(window.__agRefs instanceof Map)) return null;
    const raw = window.__agRefs.get(ref);
    if (!raw) return null;
    const el =
      raw && typeof raw.deref === "function"
        ? raw.deref()
        : raw && raw.weak && typeof raw.weak.deref === "function"
          ? raw.weak.deref()
          : raw?.el || raw;
    if (!el || !el.isConnected) return null;
    return el;
  }

  function scrollElementAndFramesIntoView(el) {
    if (!el) return;
    const frames = [];
    const topWin = window.top || window;
    let win = el.ownerDocument?.defaultView;
    let prevFrame = null;
    let guard = 0;
    while (win && win !== topWin && guard++ < 8) {
      let frameEl = null;
      try {
        frameEl = win.frameElement;
      } catch {
        break;
      }
      if (!frameEl || frameEl === prevFrame) break;
      prevFrame = frameEl;
      frames.push(frameEl);
      win = frameEl.ownerDocument?.defaultView || null;
    }
    // Scroll outermost iframe into view first, then inner iframes, then target element
    for (let i = frames.length - 1; i >= 0; i--) {
      try {
        frames[i].scrollIntoView?.({ behavior: "instant", block: "center", inline: "center" });
      } catch {
        // ignore
      }
    }
    try {
      el.scrollIntoView?.({ behavior: "instant", block: "center", inline: "center" });
    } catch {
      // ignore
    }
  }

  function computeTopLevelRect(el) {
    const r = el.getBoundingClientRect();
    let dx = 0;
    let dy = 0;
    const topWin = window.top || window;
    let win = el.ownerDocument?.defaultView;
    let prevFrame = null;
    let guard = 0;
    while (win && win !== topWin && guard++ < 8) {
      let frameEl = null;
      try {
        frameEl = win.frameElement;
      } catch {
        break;
      }
      if (!frameEl || frameEl === prevFrame) break;
      prevFrame = frameEl;
      const off = getFrameOffset(frameEl);
      dx += off.dx;
      dy += off.dy;
      win = frameEl.ownerDocument?.defaultView || null;
    }
    return {
      left: r.left + dx,
      top: r.top + dy,
      right: r.right + dx,
      bottom: r.bottom + dy,
      width: r.width,
      height: r.height,
    };
  }

  window.__agPageHelpers = {
    VERSION,
    OVERLAY_HOST_ID,
    safeQueryOne,
    safeQueryAll,
    discoverDom,
    collectRoots,
    queryOneDeep,
    getVisibleRect,
    unwrapRef,
    scrollElementAndFramesIntoView,
    computeTopLevelRect,
  };
  window.__agPageHelpersVersion = VERSION;
})();
