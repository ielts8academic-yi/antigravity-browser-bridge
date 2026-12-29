// Self-contained functions injected into pages via chrome.scripting.executeScript.
// Each exported function must remain standalone (no references to outer module scope).

export function pageSnapshot(options = {}) {
  const H = window.__agPageHelpers;
  if (!H) return { __agNeedsHelpers: true };

  const rawMaxText = options.maxTextChars;
  const skipText = rawMaxText === 0 || options.includeText === false;
  const maxTextChars = skipText
    ? 0
    : Math.min(Math.max(Number(rawMaxText ?? 20000) || 20000, 500), 80000);
  const includeLinks = options.includeLinks !== false;
  const includeInteractive = options.includeInteractive !== false;

  // 1. Discover document + open shadow roots + same-origin iframes ONCE
  const { roots, crossOriginFrames } = H.discoverDom(document, {
    includeIframes: true,
    maxDepth: 4,
  });

  const cleanText = (str, maxLen) =>
    String(str || "").replace(/\s+/g, " ").trim().slice(0, maxLen);

  // Zero-layout label extraction using textContent instead of innerText
  const getLabel = (el) => {
    const aria = el.getAttribute("aria-label");
    if (aria) return cleanText(aria, 120);
    const id = el.getAttribute("id");
    if (id) {
      try {
        const root = el.getRootNode ? el.getRootNode() : el.ownerDocument || document;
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
      const entry = roots[r];
      const q = H.safeQueryAll(entry.root, selector);
      if (!q.ok) continue;
      const list = q.list;
      for (let i = 0; i < list.length; i++) {
        const el = list[i];
        if (seen.has(el)) continue;
        seen.add(el);
        scanned++;
        if (callback(el, entry) === false || scanned >= maxScanned) return;
      }
    }
  };

  // Headings: filter visible BEFORE slicing, stop at 40
  const headings = [];
  forEachMatch("h1, h2, h3", 600, (h, entry) => {
    if (!H.getVisibleRect(h, entry.offsetX, entry.offsetY)) return;
    const text = cleanText(h.textContent, 160);
    if (text) {
      headings.push({ level: h.tagName.toLowerCase(), text });
      if (headings.length >= 40) return false;
    }
  });

  // Main page text (single innerText read, skipped completely when includeText=false or maxTextChars=0)
  let text = "";
  let textTruncated = false;
  if (!skipText) {
    let rawText = (document.body?.innerText || "").replace(/\n{3,}/g, "\n\n").trim();
    if (rawText.length < maxTextChars) {
      for (let r = 1; r < roots.length && rawText.length < maxTextChars; r++) {
        const entry = roots[r];
        if (!entry.inFrame || !entry.root.body) continue;
        const frameText = (entry.root.body.innerText || "").replace(/\n{3,}/g, "\n\n").trim();
        if (frameText) {
          rawText = rawText ? `${rawText}\n\n${frameText}` : frameText;
        }
      }
    }
    textTruncated = rawText.length > maxTextChars;
    text = textTruncated ? rawText.slice(0, maxTextChars) : rawText;
  }

  // Links: stop as soon as 60 visible unique links are collected
  const links = [];
  if (includeLinks) {
    const seenHrefs = new Set();
    forEachMatch("a[href]", 1500, (a, entry) => {
      const href = a.href;
      if (!href || (!href.startsWith("http://") && !href.startsWith("https://"))) return;
      if (seenHrefs.has(href)) return;
      if (!H.getVisibleRect(a, entry.offsetX, entry.offsetY)) return;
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

    forEachMatch(selector, 2500, (el, entry) => {
      if (el.disabled) return;
      const rect = H.getVisibleRect(el, entry.offsetX, entry.offsetY);
      if (!rect) return;

      const ref = `e${counter++}`;
      window.__agRefs.set(ref, useWeakRef ? new WeakRef(el) : el);

      const item = {
        ref,
        tag: el.tagName.toLowerCase(),
        role: el.getAttribute("role") || undefined,
        type: el.getAttribute("type") || undefined,
        label: getLabel(el),
        inViewport: rect.bottom >= 0 && rect.right >= 0 && rect.top <= vh && rect.left <= vw,
        ...(entry.inFrame ? { inFrame: true } : {}),
      };
      if (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT") {
        if (el.type === "password") {
          item.value = "[redacted]";
        } else if (el.type === "checkbox" || el.type === "radio") {
          item.checked = Boolean(el.checked);
        } else {
          item.value = String(el.value || "").slice(0, 80);
        }
      }
      if (el.tagName === "A" && el.href) {
        item.href = el.href.slice(0, 200);
      }
      interactive.push(item);
      if (interactive.length >= 150) return false;
    });
  }

  // Detect embedded PDFs including data:application/pdf URIs (reuses cached roots — zero extra DOM scan!)
  const pdfEmbeds = [];
  forEachMatch(
    "embed[type*='pdf'], object[type*='pdf'], iframe[src*='.pdf'], embed[src*='.pdf'], embed[src^='data:application/pdf'], iframe[src^='data:application/pdf'], object[data^='data:application/pdf']",
    50,
    (el) => {
      const src = el.getAttribute("src") || el.getAttribute("data") || "";
      if (src) {
        if (/^data:/i.test(src)) {
          pdfEmbeds.push(src);
        } else {
          try {
            pdfEmbeds.push(new URL(src, window.location.href).href);
          } catch {
            pdfEmbeds.push(src);
          }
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
    ...(crossOriginFrames.length > 0 ? { crossOriginFrames } : {}),
  };
}

export function pageResolveTarget(params = {}) {
  const H = window.__agPageHelpers;
  if (!H) return { __agNeedsHelpers: true };

  const { ref, selector, text, ensureFocus = false } = params;

  let el = H.unwrapRef(ref);
  if (!el && selector) {
    const q = H.queryOneDeep(selector);
    if (q.error) {
      return { found: false, error: q.error };
    }
    el = q.el;
  }
  if (!el && text) {
    const needle = String(text).replace(/\s+/g, " ").trim().toLowerCase();
    const roots = H.collectRoots(document, { includeIframes: true, maxDepth: 4 });
    const candidateSel =
      "button, a, [role='button'], [role='link'], input[type='submit'], input[type='button'], label";
    let partialMatch = null;
    for (let r = 0; r < roots.length && !el; r++) {
      const entry = roots[r];
      const q = H.safeQueryAll(entry.root, candidateSel);
      if (!q.ok) continue;
      for (let i = 0; i < q.list.length; i++) {
        const c = q.list[i];
        if (!H.getVisibleRect(c, entry.offsetX, entry.offsetY)) continue;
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

  H.scrollElementAndFramesIntoView(el);
  const rect = H.computeTopLevelRect(el);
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
  const H = window.__agPageHelpers;
  if (!H) return { __agNeedsHelpers: true };

  const { ref, selector, value } = params;

  let el = H.unwrapRef(ref);
  if (!el && selector) {
    const q = H.queryOneDeep(selector);
    if (q.error) return { ok: false, error: q.error };
    el = q.el;
  }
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

  H.scrollElementAndFramesIntoView(el);
  const rect = H.computeTopLevelRect(el);
  const elWin = el.ownerDocument?.defaultView || window;
  const selectProto = elWin?.HTMLSelectElement?.prototype || window?.HTMLSelectElement?.prototype;
  const nativeSetter = selectProto
    ? Object.getOwnPropertyDescriptor(selectProto, "value")?.set
    : null;
  if (typeof nativeSetter === "function") nativeSetter.call(el, opt.value);
  else el.value = opt.value;

  const EventCtor = elWin?.Event || Event;
  el.dispatchEvent(new EventCtor("input", { bubbles: true }));
  el.dispatchEvent(new EventCtor("change", { bubbles: true }));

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
  const H = window.__agPageHelpers;
  if (!H) return { __agNeedsHelpers: true };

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
      let el = H.unwrapRef(field.ref);
      if (!el && field.selector) {
        const q = H.queryOneDeep(field.selector);
        if (q.error) {
          results.push({ target, ok: false, error: q.error });
          continue;
        }
        el = q.el;
      }
      if (!el) {
        results.push({ target, ok: false, error: "Not found" });
        continue;
      }

      const elWin = el.ownerDocument?.defaultView || window;
      const EventCtor = elWin?.Event || Event;
      const InputEventCtor =
        typeof elWin?.InputEvent === "function"
          ? elWin.InputEvent
          : typeof InputEvent === "function"
            ? InputEvent
            : null;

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
            el.dispatchEvent(new EventCtor("change", { bubbles: true }));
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
        const selectProto =
          elWin?.HTMLSelectElement?.prototype || window?.HTMLSelectElement?.prototype;
        const setter = selectProto
          ? Object.getOwnPropertyDescriptor(selectProto, "value")?.set
          : null;
        if (typeof setter === "function") setter.call(el, opt.value);
        else el.value = opt.value;
        el.dispatchEvent(new EventCtor("input", { bubbles: true }));
        el.dispatchEvent(new EventCtor("change", { bubbles: true }));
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
            ev = InputEventCtor
              ? new InputEventCtor("input", {
                  bubbles: true,
                  inputType: "insertText",
                  data: strVal,
                })
              : new EventCtor("input", { bubbles: true });
          } catch {
            ev = new EventCtor("input", { bubbles: true });
          }
          el.dispatchEvent(ev);
          el.dispatchEvent(new EventCtor("change", { bubbles: true }));
        } else if (el.tagName === "TEXTAREA" || el.tagName === "INPUT") {
          const proto =
            el.tagName === "TEXTAREA"
              ? elWin?.HTMLTextAreaElement?.prototype || window?.HTMLTextAreaElement?.prototype
              : elWin?.HTMLInputElement?.prototype || window?.HTMLInputElement?.prototype;
          const setter = proto ? Object.getOwnPropertyDescriptor(proto, "value")?.set : null;
          el.focus?.();
          if (typeof setter === "function") setter.call(el, strVal);
          else el.value = strVal;
          el.dispatchEvent(new EventCtor("input", { bubbles: true }));
          el.dispatchEvent(new EventCtor("change", { bubbles: true }));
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
    H.scrollElementAndFramesIntoView(lastFilledEl);
    const r = H.computeTopLevelRect(lastFilledEl);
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
  const H = window.__agPageHelpers;
  if (!H) return { __agNeedsHelpers: true };

  const { direction, amount = 600, ref, selector } = params;

  let targetRect = null;
  if (ref || selector) {
    let el = H.unwrapRef(ref);
    if (!el && selector) {
      const q = H.queryOneDeep(selector);
      if (q.error) return { ok: false, error: q.error };
      el = q.el;
    }
    if (el) {
      H.scrollElementAndFramesIntoView(el);
      const r = H.computeTopLevelRect(el);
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
  const H = window.__agPageHelpers;
  if (!H) return { __agNeedsHelpers: true };

  const SEL =
    "embed[type*='pdf'], object[type*='pdf'], iframe[src*='.pdf'], embed[src*='.pdf'], embed[src^='data:application/pdf'], iframe[src^='data:application/pdf'], object[data^='data:application/pdf']";
  const found = new Set();

  const scanRoot = (root) => {
    const q = H.safeQueryAll(root, SEL);
    if (!q.ok) return;
    for (const el of q.list) {
      const src = el.getAttribute("src") || el.getAttribute("data") || "";
      if (!src) continue;
      if (/^data:/i.test(src)) {
        found.add(src);
      } else {
        try {
          found.add(new URL(src, window.location.href).href);
        } catch {
          found.add(src);
        }
      }
    }
  };

  scanRoot(document);
  if (found.size === 0) {
    const roots = H.collectRoots(document, { includeIframes: true, maxDepth: 4 });
    for (let i = 1; i < roots.length && found.size === 0; i++) {
      scanRoot(roots[i].root);
    }
  }
  return Array.from(found);
}

export async function pageWaitForCondition(params = {}) {
  const H = window.__agPageHelpers;
  if (!H) return { __agNeedsHelpers: true };

  const { selector, text, urlIncludes, sliceMs = 3000 } = params;

  const checkNow = () => {
    const href = window.location.href;
    if (urlIncludes && !href.includes(urlIncludes)) return { matched: false };
    if (selector) {
      const q = H.queryOneDeep(selector);
      if (q.error) return { matched: false, error: q.error };
      if (!q.el) return { matched: false };
    }
    if (text) {
      // Fast zero-layout pre-check: if textContent doesn't contain the substring
      // (after whitespace collapse if multi-word), skip expensive innerText completely.
      const rawContent = document.body?.textContent || "";
      if (!rawContent.includes(text)) {
        if (!rawContent.replace(/\s+/g, " ").includes(text.replace(/\s+/g, " "))) {
          return { matched: false };
        }
      }
      if (!(document.body?.innerText || "").includes(text)) return { matched: false };
    }
    return { matched: true };
  };

  const initial = checkNow();
  if (initial.error) {
    return { matched: false, error: initial.error, url: window.location.href };
  }
  if (initial.matched) {
    return { matched: true, url: window.location.href, title: document.title };
  }

  const maxWait = Math.min(Math.max(Number(sliceMs) || 3000, 200), 5000);
  return new Promise((resolve) => {
    let settled = false;
    let debounceTimer = null;
    let pollTimer = null;
    let deadlineTimer = null;
    let observer = null;

    const finish = (matched, error = undefined) => {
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
          : { matched: false, url: window.location.href, ...(error ? { error } : {}) }
      );
    };

    const scheduleCheck = () => {
      if (settled || debounceTimer) return;
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        const r = checkNow();
        if (r.error) finish(false, r.error);
        else if (r.matched) finish(true);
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

    // Low-frequency fallback for SPA history.pushState, Shadow DOM, or iframe mutations
    pollTimer = setInterval(() => {
      const r = checkNow();
      if (r.error) finish(false, r.error);
      else if (r.matched) finish(true);
    }, 1000);

    deadlineTimer = setTimeout(() => finish(false), maxWait);
  });
}

export function pageCheckWait(params = {}) {
  const H = window.__agPageHelpers;
  if (!H) return { __agNeedsHelpers: true };

  const { selector, text, urlIncludes } = params;

  if (urlIncludes && !window.location.href.includes(urlIncludes)) {
    return { matched: false, url: window.location.href };
  }
  if (selector) {
    const q = H.queryOneDeep(selector);
    if (q.error) {
      return { matched: false, error: q.error, url: window.location.href };
    }
    if (!q.el) {
      return { matched: false, url: window.location.href };
    }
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
