// Self-contained functions injected into pages via chrome.scripting.executeScript.
// Each exported function must remain standalone (no references to outer module scope).

export function pageSnapshot(options = {}) {
  const OVERLAY_HOST_ID = "__ag_agent_overlay_host__";
  const includeText = options.includeText !== false && options.maxTextChars !== 0;
  const maxTextChars = Math.min(Math.max(Number(options.maxTextChars) || 20000, 500), 80000);
  const includeLinks = options.includeLinks !== false;
  const includeInteractive = options.includeInteractive !== false;

  // 1. Discover document + open shadow roots ONCE (skipping extension overlay host)
  const roots = [document];
  const seenRoots = new Set(roots);
  const collectShadowRoots = (root) => {
    if (!root || !root.querySelectorAll) return;
    const all = root.querySelectorAll("*");
    for (let i = 0; i < all.length; i++) {
      const node = all[i];
      if (node.id === OVERLAY_HOST_ID) continue;
      if (node.shadowRoot && !seenRoots.has(node.shadowRoot)) {
        seenRoots.add(node.shadowRoot);
        roots.push(node.shadowRoot);
        collectShadowRoots(node.shadowRoot);
      }
    }
  };
  collectShadowRoots(document);

  // Returns DOMRect if visible, null if hidden (single rect call; avoids getComputedStyle when checkVisibility exists)
  const getVisibleRect = (el) => {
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
      const style = window.getComputedStyle(el);
      if (style.visibility === "hidden" || style.display === "none" || parseFloat(style.opacity) === 0) {
        return null;
      }
    }
    return rect;
  };

  const cleanText = (str, maxLen) =>
    String(str || "").replace(/\s+/g, " ").trim().slice(0, maxLen);

  // Zero-layout label extraction using textContent instead of innerText
  const getLabel = (el) => {
    const aria = el.getAttribute("aria-label");
    if (aria) return cleanText(aria, 120);
    const id = el.getAttribute("id");
    if (id) {
      try {
        const root = el.getRootNode ? el.getRootNode() : document;
        const lbl = root.querySelector?.(`label[for="${CSS.escape(id)}"]`);
        if (lbl && lbl.textContent) {
          const t = cleanText(lbl.textContent, 120);
          if (t) return t;
        }
      } catch {
        // ignore invalid selector
      }
    }
    if (el.labels && el.labels.length > 0) {
      const t = cleanText(el.labels[0].textContent, 120);
      if (t) return t;
    }
    return cleanText(
      el.getAttribute("placeholder") ||
        el.getAttribute("title") ||
        el.textContent ||
        el.getAttribute("name") ||
        el.getAttribute("value") ||
        "",
      120
    );
  };

  // Helper: iterate matching elements across cached roots with early exit
  const forEachMatch = (selector, maxScanned, callback) => {
    const seen = new Set();
    let scanned = 0;
    for (let r = 0; r < roots.length; r++) {
      let list;
      try {
        list = roots[r].querySelectorAll(selector);
      } catch {
        continue;
      }
      for (let i = 0; i < list.length; i++) {
        const el = list[i];
        if (seen.has(el)) continue;
        seen.add(el);
        scanned++;
        if (callback(el) === false || scanned >= maxScanned) return;
      }
    }
  };

  // Headings: filter visible BEFORE slicing, stop at 40
  const headings = [];
  forEachMatch("h1, h2, h3", 600, (h) => {
    if (!getVisibleRect(h)) return;
    const text = cleanText(h.textContent, 160);
    if (text) {
      headings.push({ level: h.tagName.toLowerCase(), text });
      if (headings.length >= 40) return false;
    }
  });

  // Main page text (single innerText read, skipped when includeText=false or maxTextChars=0)
  let text = "";
  let textTruncated = false;
  if (includeText) {
    const rawText = (document.body?.innerText || "").replace(/\n{3,}/g, "\n\n").trim();
    textTruncated = rawText.length > maxTextChars;
    text = textTruncated ? rawText.slice(0, maxTextChars) : rawText;
  }

  // Links: stop as soon as 60 visible unique links are collected
  const links = [];
  if (includeLinks) {
    const seenHrefs = new Set();
    forEachMatch("a[href]", 1500, (a) => {
      const href = a.href;
      if (!href || (!href.startsWith("http://") && !href.startsWith("https://"))) return;
      if (seenHrefs.has(href)) return;
      if (!getVisibleRect(a)) return;
      seenHrefs.add(href);
      links.push({
        text: cleanText(a.textContent || a.getAttribute("aria-label") || "", 100),
        href,
      });
      if (links.length >= 60) return false;
    });
  }

  // Interactive elements: reuse rect from getVisibleRect + WeakRef storage
  const interactive = [];
  if (includeInteractive) {
    window.__agRefs = new Map();
    const useWeakRef = typeof WeakRef === "function";
    const selector = [
      "a[href]",
      "button",
      "input:not([type='hidden'])",
      "select",
      "textarea",
      "[role='button']",
      "[role='link']",
      "[role='checkbox']",
      "[role='radio']",
      "[role='combobox']",
      "[role='tab']",
      "[contenteditable='true']",
    ].join(",");

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let counter = 1;

    forEachMatch(selector, 2500, (el) => {
      if (el.disabled) return;
      const rect = getVisibleRect(el);
      if (!rect) return;

      const ref = `e${counter++}`;
      window.__agRefs.set(ref, useWeakRef ? new WeakRef(el) : el);

      const entry = {
        ref,
        tag: el.tagName.toLowerCase(),
        role: el.getAttribute("role") || undefined,
        type: el.getAttribute("type") || undefined,
        label: getLabel(el),
        inViewport: rect.bottom >= 0 && rect.right >= 0 && rect.top <= vh && rect.left <= vw,
      };
      if (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT") {
        if (el.type === "password") {
          entry.value = "[redacted]";
        } else if (el.type === "checkbox" || el.type === "radio") {
          entry.checked = Boolean(el.checked);
        } else {
          entry.value = String(el.value || "").slice(0, 80);
        }
      }
      if (el.tagName === "A" && el.href) {
        entry.href = el.href.slice(0, 200);
      }
      interactive.push(entry);
      if (interactive.length >= 150) return false;
    });
  }

  // Detect embedded PDFs (reuses cached roots — zero extra DOM scan!)
  const pdfEmbeds = [];
  forEachMatch(
    "embed[type*='pdf'], object[type*='pdf'], iframe[src*='.pdf'], embed[src*='.pdf']",
    50,
    (el) => {
      const src = el.getAttribute("src") || el.getAttribute("data") || "";
      if (src) {
        try {
          pdfEmbeds.push(new URL(src, window.location.href).href);
        } catch {
          pdfEmbeds.push(src);
        }
      }
    }
  );

  return {
    title: document.title,
    url: window.location.href,
    viewport: {
      width: window.innerWidth,
      height: window.innerHeight,
      scrollY: window.scrollY,
      scrollHeight: document.documentElement.scrollHeight,
    },
    headings,
    text,
    textTruncated,
    links,
    interactive,
    pdfEmbeds: Array.from(new Set(pdfEmbeds)),
  };
}

export function pageResolveTarget(params = {}) {
  const OVERLAY_HOST_ID = "__ag_agent_overlay_host__";
  const { ref, selector, text, ensureFocus = false } = params;

  const queryOneDeep = (sel) => {
    try {
      const direct = document.querySelector(sel);
      if (direct) return direct;
    } catch {
      return null;
    }
    const visit = (root) => {
      const all = root.querySelectorAll ? root.querySelectorAll("*") : [];
      for (const node of all) {
        if (node.id === OVERLAY_HOST_ID) continue;
        if (node.shadowRoot) {
          try {
            const hit = node.shadowRoot.querySelector(sel);
            if (hit) return hit;
          } catch {
            return null;
          }
          const nested = visit(node.shadowRoot);
          if (nested) return nested;
        }
      }
      return null;
    };
    return visit(document);
  };

  const queryAllDeep = (sel) => {
    const out = [];
    const visit = (root) => {
      try {
        for (const el of root.querySelectorAll(sel)) out.push(el);
      } catch {
        // ignore
      }
      for (const node of root.querySelectorAll("*")) {
        if (node.id === OVERLAY_HOST_ID) continue;
        if (node.shadowRoot) visit(node.shadowRoot);
      }
    };
    visit(document);
    return out;
  };

  const isVisible = (node) => {
    if (!node || node.hidden) return false;
    if (node.style && (node.style.display === "none" || node.style.visibility === "hidden")) return false;
    if (typeof node.checkVisibility === "function") {
      try {
        if (!node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
      } catch {
        // fallback below
      }
    }
    const r = node.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    if (typeof node.checkVisibility !== "function" && typeof window.getComputedStyle === "function") {
      const style = window.getComputedStyle(node);
      if (style && (style.display === "none" || style.visibility === "hidden" || parseFloat(style.opacity) === 0)) {
        return false;
      }
    }
    return true;
  };

  const unwrapRef = (r) => {
    if (!r || !(window.__agRefs instanceof Map)) return null;
    const raw = window.__agRefs.get(r);
    const resolved = raw && typeof raw.deref === "function" ? raw.deref() : raw;
    return resolved && resolved.isConnected ? resolved : null;
  };

  let el = unwrapRef(ref);
  if (!el && selector) {
    el = queryOneDeep(selector);
  }
  if (!el && text) {
    const needle = String(text).replace(/\s+/g, " ").trim().toLowerCase();
    const candidates = queryAllDeep(
      "button, a, [role='button'], [role='link'], input[type='submit'], input[type='button'], label"
    );
    let partialMatch = null;
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i];
      if (!isVisible(c)) continue;
      const lbl = String(c.textContent || c.value || c.getAttribute("aria-label") || "")
        .replace(/\s+/g, " ")
        .trim()
        .toLowerCase();
      if (lbl === needle) {
        el = c;
        break;
      }
      if (!partialMatch && lbl.includes(needle)) {
        partialMatch = c;
      }
    }
    if (!el) el = partialMatch;
  }

  if (!el) {
    return {
      found: false,
      error: ref
        ? `Element ref "${ref}" not found or stale. Call browser_get_page_content again.`
        : `Target element not found (${selector || text || "no target specified"}).`,
    };
  }

  el.scrollIntoView({ behavior: "instant", block: "center", inline: "center" });
  const rect = el.getBoundingClientRect();
  if (rect.width < 1 || rect.height < 1) {
    return {
      found: false,
      error: `Target element (${ref || selector || text}) is hidden or zero-sized (${Math.round(rect.width)}x${Math.round(rect.height)}).`,
    };
  }

  if (ensureFocus && typeof el.focus === "function") {
    el.focus();
  }

  return {
    found: true,
    x: Math.round(rect.left + rect.width / 2),
    y: Math.round(rect.top + rect.height / 2),
    left: Math.round(rect.left),
    top: Math.round(rect.top),
    width: Math.round(rect.width),
    height: Math.round(rect.height),
    rect: {
      left: Math.round(rect.left),
      top: Math.round(rect.top),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    },
    tag: el.tagName.toLowerCase(),
    type: el.getAttribute("type") || undefined,
    text: String(el.textContent || el.value || el.getAttribute("aria-label") || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 100),
  };
}

export function pageSelectOption(params = {}) {
  const OVERLAY_HOST_ID = "__ag_agent_overlay_host__";
  const { ref, selector, value } = params;
  const queryOneDeep = (sel) => {
    try {
      const direct = document.querySelector(sel);
      if (direct) return direct;
    } catch {
      return null;
    }
    const visit = (root) => {
      for (const node of root.querySelectorAll("*")) {
        if (node.id === OVERLAY_HOST_ID) continue;
        if (node.shadowRoot) {
          try {
            const hit = node.shadowRoot.querySelector(sel);
            if (hit) return hit;
          } catch {
            return null;
          }
          const nested = visit(node.shadowRoot);
          if (nested) return nested;
        }
      }
      return null;
    };
    return visit(document);
  };

  let el = null;
  if (ref && window.__agRefs instanceof Map) {
    const raw = window.__agRefs.get(ref);
    el = raw && typeof raw.deref === "function" ? raw.deref() : raw;
    if (el && !el.isConnected) el = null;
  }
  if (!el && selector) el = queryOneDeep(selector);
  if (!el || el.tagName !== "SELECT") {
    return { ok: false, error: "Target is not a <select> element or was not found." };
  }

  const target = String(value);
  const lower = target.toLowerCase();
  const opt =
    Array.from(el.options).find((o) => o.value === target) ||
    Array.from(el.options).find((o) => o.text.trim().toLowerCase() === lower) ||
    Array.from(el.options).find((o) => o.text.trim().toLowerCase().includes(lower));

  if (!opt) {
    return {
      ok: false,
      error: `Option "${target}" not found. Available: ${Array.from(el.options)
        .slice(0, 20)
        .map((o) => o.text.trim() || o.value)
        .join(", ")}`,
    };
  }

  el.scrollIntoView({ behavior: "instant", block: "center" });
  const rect = el.getBoundingClientRect();
  const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, "value")?.set;
  if (nativeSetter) nativeSetter.call(el, opt.value);
  else el.value = opt.value;

  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));

  return {
    ok: true,
    selectedValue: opt.value,
    selectedText: opt.text.trim(),
    x: Math.round(rect.left + rect.width / 2),
    y: Math.round(rect.top + rect.height / 2),
    rect: {
      left: Math.round(rect.left),
      top: Math.round(rect.top),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    },
  };
}

export function pageFillForm(fields = []) {
  const OVERLAY_HOST_ID = "__ag_agent_overlay_host__";
  const queryOneDeep = (sel) => {
    try {
      const direct = document.querySelector(sel);
      if (direct) return direct;
    } catch {
      return null;
    }
    const visit = (root) => {
      for (const node of root.querySelectorAll("*")) {
        if (node.id === OVERLAY_HOST_ID) continue;
        if (node.shadowRoot) {
          try {
            const hit = node.shadowRoot.querySelector(sel);
            if (hit) return hit;
          } catch {
            return null;
          }
          const nested = visit(node.shadowRoot);
          if (nested) return nested;
        }
      }
      return null;
    };
    return visit(document);
  };

  const parseBool = (val) => {
    if (typeof val === "boolean") return val;
    if (typeof val === "number") return val !== 0;
    const s = String(val ?? "").trim().toLowerCase();
    if (s === "false" || s === "0" || s === "no" || s === "off" || s === "") return false;
    return true;
  };

  const results = [];
  let lastFilledEl = null;
  let lastResultIndex = -1;

  for (const field of fields) {
    const target = field.ref || field.selector || "(unknown)";
    try {
      let el = null;
      if (field.ref && window.__agRefs instanceof Map) {
        const raw = window.__agRefs.get(field.ref);
        el = raw && typeof raw.deref === "function" ? raw.deref() : raw || null;
        if (el && !el.isConnected) el = null;
      }
      if (!el && field.selector) el = queryOneDeep(field.selector);
      if (!el) {
        results.push({ target, ok: false, error: "Not found" });
        continue;
      }

      const kind =
        field.type ||
        (el.tagName === "SELECT"
          ? "select"
          : el.type === "checkbox"
            ? "checkbox"
            : el.type === "radio"
              ? "radio"
              : "text");

      if (kind === "checkbox" || kind === "radio") {
        if (el.tagName !== "INPUT" && el.getAttribute?.("role") !== kind) {
          results.push({
            target,
            ok: false,
            error: `Expected ${kind} input, found <${String(el.tagName || "node").toLowerCase()}>`,
          });
          continue;
        }
        const desired = parseBool(field.value);
        const current = Boolean(el.checked);
        let changed = false;
        // Radios cannot be unchecked by clicking the checked radio itself
        if (kind === "radio" && !desired) {
          changed = false;
        } else if (current !== desired) {
          changed = true;
          el.click(); // natively dispatches input + change once
          if (Boolean(el.checked) !== desired && !el.disabled) {
            el.checked = desired;
            el.dispatchEvent(new Event("change", { bubbles: true }));
          }
        }
        results.push({ target, ok: true, checked: Boolean(el.checked), changed });
        lastFilledEl = el;
        lastResultIndex = results.length - 1;
      } else if (kind === "select") {
        if (el.tagName !== "SELECT") {
          results.push({
            target,
            ok: false,
            error: `Expected <select>, found <${String(el.tagName || "node").toLowerCase()}>`,
          });
          continue;
        }
        const valStr = String(field.value ?? "");
        const lower = valStr.toLowerCase();
        const opts = Array.from(el.options || []);
        const opt =
          opts.find((o) => o.value === valStr) ||
          opts.find((o) => o.text.trim().toLowerCase() === lower) ||
          opts.find((o) => o.text.trim().toLowerCase().includes(lower));
        if (!opt) {
          results.push({ target, ok: false, error: `Option "${valStr}" not found` });
          continue;
        }
        const setter = window?.HTMLSelectElement?.prototype
          ? Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, "value")?.set
          : null;
        if (typeof setter === "function") setter.call(el, opt.value);
        else el.value = opt.value;
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
        results.push({ target, ok: true, value: opt.value });
        lastFilledEl = el;
        lastResultIndex = results.length - 1;
      } else {
        const strVal = String(field.value ?? "");
        if (el.isContentEditable) {
          el.focus?.();
          el.textContent = strVal;
          let ev;
          try {
            ev =
              typeof InputEvent === "function"
                ? new InputEvent("input", { bubbles: true, inputType: "insertText", data: strVal })
                : new Event("input", { bubbles: true });
          } catch {
            ev = new Event("input", { bubbles: true });
          }
          el.dispatchEvent(ev);
          el.dispatchEvent(new Event("change", { bubbles: true }));
        } else if (el.tagName === "TEXTAREA" || el.tagName === "INPUT") {
          const proto =
            el.tagName === "TEXTAREA"
              ? window?.HTMLTextAreaElement?.prototype
              : window?.HTMLInputElement?.prototype;
          const setter = proto ? Object.getOwnPropertyDescriptor(proto, "value")?.set : null;
          el.focus?.();
          if (typeof setter === "function") setter.call(el, strVal);
          else el.value = strVal;
          el.dispatchEvent(new Event("input", { bubbles: true }));
          el.dispatchEvent(new Event("change", { bubbles: true }));
        } else {
          results.push({
            target,
            ok: false,
            error: `Element <${String(el.tagName || "node").toLowerCase()}> is not a fillable input, textarea, or contenteditable.`,
          });
          continue;
        }
        results.push({ target, ok: true });
        lastFilledEl = el;
        lastResultIndex = results.length - 1;
      }
    } catch (err) {
      results.push({ target, ok: false, error: String(err?.message || err) });
    }
  }

  // Single layout read at the end for the overlay focus highlight box
  if (lastFilledEl && lastResultIndex >= 0) {
    lastFilledEl.scrollIntoView?.({ behavior: "instant", block: "center" });
    const r = lastFilledEl.getBoundingClientRect();
    results[lastResultIndex].rect = {
      left: Math.round(r.left),
      top: Math.round(r.top),
      width: Math.round(r.width),
      height: Math.round(r.height),
    };
  }
  return results;
}

export function pageScroll(params = {}) {
  const OVERLAY_HOST_ID = "__ag_agent_overlay_host__";
  const { direction, amount = 600, ref, selector } = params;
  const queryOneDeep = (sel) => {
    try {
      const direct = document.querySelector(sel);
      if (direct) return direct;
    } catch {
      return null;
    }
    const visit = (root) => {
      for (const node of root.querySelectorAll("*")) {
        if (node.id === OVERLAY_HOST_ID) continue;
        if (node.shadowRoot) {
          try {
            const hit = node.shadowRoot.querySelector(sel);
            if (hit) return hit;
          } catch {
            return null;
          }
          const nested = visit(node.shadowRoot);
          if (nested) return nested;
        }
      }
      return null;
    };
    return visit(document);
  };

  let targetRect = null;
  if (ref || selector) {
    let el = null;
    if (ref && window.__agRefs instanceof Map) {
      const raw = window.__agRefs.get(ref);
      el = raw && typeof raw.deref === "function" ? raw.deref() : raw;
      if (el && !el.isConnected) el = null;
    }
    if (!el && selector) el = queryOneDeep(selector);
    if (el) {
      el.scrollIntoView({ behavior: "instant", block: "center" });
      const r = el.getBoundingClientRect();
      targetRect = {
        left: Math.round(r.left),
        top: Math.round(r.top),
        width: Math.round(r.width),
        height: Math.round(r.height),
      };
    } else {
      return { ok: false, error: "Scroll target not found" };
    }
  } else if (direction === "top") {
    window.scrollTo({ top: 0, behavior: "instant" });
  } else if (direction === "bottom") {
    window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" });
  } else if (direction === "up") {
    window.scrollBy({ top: -Math.abs(Number(amount) || 600), behavior: "instant" });
  } else {
    window.scrollBy({ top: Math.abs(Number(amount) || 600), behavior: "instant" });
  }

  return {
    ok: true,
    scrollX: window.scrollX,
    scrollY: window.scrollY,
    innerHeight: window.innerHeight,
    scrollHeight: document.documentElement.scrollHeight,
    ...(targetRect ? { rect: targetRect } : {}),
  };
}

export function pageFindPdfEmbeds() {
  const OVERLAY_HOST_ID = "__ag_agent_overlay_host__";
  const SEL = "embed[type*='pdf'], object[type*='pdf'], iframe[src*='.pdf'], embed[src*='.pdf']";
  const found = new Set();

  const scanRoot = (root) => {
    try {
      for (const el of root.querySelectorAll(SEL)) {
        const src = el.getAttribute("src") || el.getAttribute("data") || "";
        if (!src) continue;
        try {
          found.add(new URL(src, window.location.href).href);
        } catch {
          found.add(src);
        }
      }
    } catch {
      // ignore
    }
  };

  scanRoot(document);
  if (found.size === 0) {
    const visitShadows = (root) => {
      for (const node of root.querySelectorAll("*")) {
        if (node.id === OVERLAY_HOST_ID) continue;
        if (node.shadowRoot) {
          scanRoot(node.shadowRoot);
          if (found.size > 0) return;
          visitShadows(node.shadowRoot);
        }
      }
    };
    visitShadows(document);
  }
  return Array.from(found);
}

export async function pageWaitForCondition(params = {}) {
  const { selector, text, urlIncludes, sliceMs = 3000 } = params;
  const OVERLAY_HOST_ID = "__ag_agent_overlay_host__";

  const queryOneDeep = (sel) => {
    try {
      const direct = document.querySelector(sel);
      if (direct) return direct;
    } catch {
      return null;
    }
    const visit = (root) => {
      for (const node of root.querySelectorAll("*")) {
        if (node.id === OVERLAY_HOST_ID) continue;
        if (node.shadowRoot) {
          try {
            const hit = node.shadowRoot.querySelector(sel);
            if (hit) return hit;
          } catch {
            return null;
          }
          const nested = visit(node.shadowRoot);
          if (nested) return nested;
        }
      }
      return null;
    };
    return visit(document);
  };

  const checkNow = () => {
    const href = window.location.href;
    if (urlIncludes && !href.includes(urlIncludes)) return false;
    if (selector && !queryOneDeep(selector)) return false;
    if (text) {
      // Fast zero-layout pre-check: if textContent doesn't contain the substring
      // (after whitespace collapse if multi-word), skip expensive innerText completely.
      const rawContent = document.body?.textContent || "";
      if (!rawContent.includes(text)) {
        if (!rawContent.replace(/\s+/g, " ").includes(text.replace(/\s+/g, " "))) {
          return false;
        }
      }
      if (!(document.body?.innerText || "").includes(text)) return false;
    }
    return true;
  };

  if (checkNow()) {
    return { matched: true, url: window.location.href, title: document.title };
  }

  const maxWait = Math.min(Math.max(Number(sliceMs) || 3000, 200), 5000);
  return new Promise((resolve) => {
    let settled = false;
    let debounceTimer = null;
    let pollTimer = null;
    let deadlineTimer = null;
    let observer = null;

    const finish = (matched) => {
      if (settled) return;
      settled = true;
      if (debounceTimer) clearTimeout(debounceTimer);
      if (pollTimer) clearInterval(pollTimer);
      if (deadlineTimer) clearTimeout(deadlineTimer);
      if (observer) {
        try {
          observer.disconnect();
        } catch {
          // ignore
        }
      }
      resolve(
        matched
          ? { matched: true, url: window.location.href, title: document.title }
          : { matched: false, url: window.location.href }
      );
    };

    const scheduleCheck = () => {
      if (settled || debounceTimer) return;
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        if (checkNow()) finish(true);
      }, 150);
    };

    try {
      if (document.documentElement && typeof MutationObserver === "function") {
        observer = new MutationObserver(scheduleCheck);
        observer.observe(document.documentElement, {
          childList: true,
          subtree: true,
          characterData: Boolean(text),
          attributes: Boolean(selector),
        });
      }
    } catch {
      // fallback to interval below
    }

    // Low-frequency fallback for SPA history.pushState or Shadow DOM mutations
    pollTimer = setInterval(() => {
      if (checkNow()) finish(true);
    }, 1000);

    deadlineTimer = setTimeout(() => finish(false), maxWait);
  });
}

export function pageCheckWait(params = {}) {
  const OVERLAY_HOST_ID = "__ag_agent_overlay_host__";
  const { selector, text, urlIncludes } = params;
  const queryOneDeep = (sel) => {
    try {
      const direct = document.querySelector(sel);
      if (direct) return direct;
    } catch {
      return null;
    }
    const visit = (root) => {
      for (const node of root.querySelectorAll("*")) {
        if (node.id === OVERLAY_HOST_ID) continue;
        if (node.shadowRoot) {
          try {
            const hit = node.shadowRoot.querySelector(sel);
            if (hit) return hit;
          } catch {
            return null;
          }
          const nested = visit(node.shadowRoot);
          if (nested) return nested;
        }
      }
      return null;
    };
    return visit(document);
  };

  if (urlIncludes && !window.location.href.includes(urlIncludes)) {
    return { matched: false, url: window.location.href };
  }
  if (selector && !queryOneDeep(selector)) {
    return { matched: false, url: window.location.href };
  }
  if (text) {
    const rawContent = document.body?.textContent || "";
    if (!rawContent.includes(text)) {
      if (!rawContent.replace(/\s+/g, " ").includes(text.replace(/\s+/g, " "))) {
        return { matched: false, url: window.location.href };
      }
    }
    if (!(document.body?.innerText || "").includes(text)) {
      return { matched: false, url: window.location.href };
    }
  }
  return { matched: true, url: window.location.href, title: document.title };
}

export async function pageOpenBlobPdf(url, maxBytes) {
  const STORE_KEY = "__agBlobHandles";
  let res;
  try {
    res = await fetch(url, { credentials: "include" });
  } catch (err) {
    return { ok: false, error: `Failed to fetch blob URL: ${err?.message || err}` };
  }
  if (!res.ok) {
    return { ok: false, error: `HTTP ${res.status} fetching ${url}` };
  }

  const contentLen = Number(res.headers.get("content-length") || 0);
  if (contentLen > maxBytes) {
    return { ok: false, error: `PDF exceeds maxBytes (${contentLen} > ${maxBytes})` };
  }

  const blob = await res.blob();
  if (blob.size > maxBytes) {
    return { ok: false, error: `PDF exceeds maxBytes (${blob.size} > ${maxBytes})` };
  }
  if (blob.size < 4) {
    return { ok: false, error: "Fetched blob resource is too small to be a valid PDF." };
  }

  // Verify %PDF magic bytes BEFORE allocating or encoding the full file
  const head = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
  if (head[0] !== 0x25 || head[1] !== 0x50 || head[2] !== 0x44 || head[3] !== 0x46) {
    return {
      ok: false,
      error: `Fetched blob resource is not a valid PDF (missing %PDF header, Content-Type: ${
        blob.type || res.headers.get("content-type") || "unknown"
      }).`,
    };
  }

  if (!(window[STORE_KEY] instanceof Map)) {
    window[STORE_KEY] = new Map();
  }
  const handleId = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  const expireTimer = setTimeout(() => {
    window[STORE_KEY]?.delete(handleId);
  }, 120_000);
  window[STORE_KEY].set(handleId, { blob, expireTimer });

  return {
    ok: true,
    handleId,
    mimeType: blob.type || res.headers.get("content-type") || "application/pdf",
    sizeBytes: blob.size,
  };
}

export async function pageReadBlobChunk(handleId, offset, length) {
  const STORE_KEY = "__agBlobHandles";
  const entry = window[STORE_KEY]?.get(handleId);
  if (!entry?.blob) {
    return { ok: false, error: "Blob handle expired or not found." };
  }
  const slice = entry.blob.slice(offset, offset + length);
  if (typeof FileReader !== "undefined") {
    const base64 = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = String(reader.result || "");
        const comma = result.indexOf(",");
        resolve(comma === -1 ? "" : result.slice(comma + 1));
      };
      reader.onerror = () => reject(reader.error || new Error("FileReader failed"));
      reader.readAsDataURL(slice);
    });
    return { ok: true, base64, byteLength: slice.size };
  }
  // Fallback for environments without FileReader (e.g., Node unit tests)
  const bytes = new Uint8Array(await slice.arrayBuffer());
  const parts = [];
  for (let i = 0; i < bytes.length; i += 0x8000) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)));
  }
  return { ok: true, base64: btoa(parts.join("")), byteLength: bytes.byteLength };
}

export function pageCloseBlob(handleId) {
  const STORE_KEY = "__agBlobHandles";
  const store = window[STORE_KEY];
  if (store instanceof Map) {
    const entry = store.get(handleId);
    if (entry?.expireTimer) clearTimeout(entry.expireTimer);
    store.delete(handleId);
  }
  return { ok: true };
}

export async function pageFetchBlobUrl(url, maxBytes) {
  const res = await fetch(url, { credentials: "include" });
  if (!res.ok) {
    return { ok: false, error: `HTTP ${res.status} fetching ${url}` };
  }
  const contentLen = Number(res.headers.get("content-length") || 0);
  if (contentLen > maxBytes) {
    return { ok: false, error: `PDF exceeds maxBytes (${contentLen} > ${maxBytes})` };
  }
  const blob = await res.blob();
  if (blob.size > maxBytes) {
    return { ok: false, error: `PDF exceeds maxBytes (${blob.size} > ${maxBytes})` };
  }
  if (blob.size < 4) {
    return { ok: false, error: "Fetched blob resource is too small to be a valid PDF." };
  }
  const head = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
  if (head[0] !== 0x25 || head[1] !== 0x50 || head[2] !== 0x44 || head[3] !== 0x46) {
    return {
      ok: false,
      error: `Fetched blob resource is not a valid PDF (missing %PDF header, Content-Type: ${
        blob.type || res.headers.get("content-type") || "unknown"
      }).`,
    };
  }
  if (typeof FileReader !== "undefined") {
    const base64 = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = String(reader.result || "");
        const comma = result.indexOf(",");
        resolve(comma === -1 ? "" : result.slice(comma + 1));
      };
      reader.onerror = () => reject(reader.error || new Error("FileReader failed"));
      reader.readAsDataURL(blob);
    });
    return {
      ok: true,
      mimeType: blob.type || res.headers.get("content-type") || "application/pdf",
      sizeBytes: blob.size,
      base64,
    };
  }
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const parts = [];
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + step)));
  }
  return {
    ok: true,
    mimeType: blob.type || res.headers.get("content-type") || "application/pdf",
    sizeBytes: blob.size,
    base64: btoa(parts.join("")),
  };
}
