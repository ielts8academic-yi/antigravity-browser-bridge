// Self-contained functions injected into pages via chrome.scripting.executeScript.
// Each exported function must remain standalone (no references to outer module scope).

export function pageSnapshot(options = {}) {
  const maxTextChars = Math.min(Math.max(Number(options.maxTextChars) || 20000, 500), 80000);
  const includeLinks = options.includeLinks !== false;
  const includeInteractive = options.includeInteractive !== false;

  const queryAllDeep = (selector, maxCount = Infinity) => {
    const out = [];
    const seen = new Set();
    const visit = (root) => {
      if (!root || out.length >= maxCount) return;
      try {
        for (const el of root.querySelectorAll(selector)) {
          if (!seen.has(el)) {
            seen.add(el);
            out.push(el);
            if (out.length >= maxCount) return;
          }
        }
      } catch {
        // ignore invalid selector in root
      }
      const all = root.querySelectorAll ? root.querySelectorAll("*") : [];
      for (const node of all) {
        if (node.shadowRoot) {
          visit(node.shadowRoot);
          if (out.length >= maxCount) return;
        }
      }
    };
    visit(document);
    return out;
  };

  const isVisible = (el) => {
    const rect = el.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return false;
    const style = window.getComputedStyle(el);
    if (style.visibility === "hidden" || style.display === "none" || parseFloat(style.opacity) === 0) {
      return false;
    }
    return true;
  };

  const getLabel = (el) => {
    const aria = el.getAttribute("aria-label");
    if (aria) return aria.trim();
    const id = el.getAttribute("id");
    if (id) {
      try {
        const root = el.getRootNode ? el.getRootNode() : document;
        const lbl = root.querySelector?.(`label[for="${CSS.escape(id)}"]`);
        if (lbl && lbl.innerText) return lbl.innerText.trim();
      } catch {
        // ignore invalid selector
      }
    }
    if (el.labels && el.labels.length > 0) {
      const txt = el.labels[0].innerText?.trim();
      if (txt) return txt;
    }
    return (
      el.getAttribute("placeholder") ||
      el.getAttribute("title") ||
      el.innerText ||
      el.getAttribute("name") ||
      el.getAttribute("value") ||
      ""
    )
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 120);
  };

  const headings = queryAllDeep("h1, h2, h3", 200)
    .filter(isVisible)
    .slice(0, 40)
    .map((h) => ({ level: h.tagName.toLowerCase(), text: (h.innerText || "").replace(/\s+/g, " ").trim().slice(0, 160) }))
    .filter((h) => h.text);

  const rawText = (document.body?.innerText || "").replace(/\n{3,}/g, "\n\n").trim();
  const textTruncated = rawText.length > maxTextChars;
  const text = textTruncated ? rawText.slice(0, maxTextChars) : rawText;

  const links = [];
  if (includeLinks) {
    const seen = new Set();
    for (const a of queryAllDeep("a[href]", 400)) {
      if (!isVisible(a)) continue;
      const href = a.href;
      if (!href || (!href.startsWith("http://") && !href.startsWith("https://"))) continue;
      if (seen.has(href)) continue;
      seen.add(href);
      links.push({
        text: (a.innerText || a.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim().slice(0, 100),
        href,
      });
      if (links.length >= 60) break;
    }
  }

  const interactive = [];
  if (includeInteractive) {
    window.__agRefs = new Map();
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

    let counter = 1;
    for (const el of queryAllDeep(selector, 600)) {
      if (!isVisible(el)) continue;
      if (el.disabled) continue;
      const ref = `e${counter++}`;
      window.__agRefs.set(ref, el);

      const rect = el.getBoundingClientRect();
      const entry = {
        ref,
        tag: el.tagName.toLowerCase(),
        role: el.getAttribute("role") || undefined,
        type: el.getAttribute("type") || undefined,
        label: getLabel(el),
        inViewport:
          rect.bottom >= 0 &&
          rect.right >= 0 &&
          rect.top <= window.innerHeight &&
          rect.left <= window.innerWidth,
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
      if (interactive.length >= 150) break;
    }
  }

  // Detect embedded PDFs (including inside open Shadow DOM) so fetch_pdf can discover them cleanly
  const pdfEmbeds = [];
  for (const el of queryAllDeep(
    "embed[type*='pdf'], object[type*='pdf'], iframe[src*='.pdf'], embed[src*='.pdf']",
    50
  )) {
    const src = el.getAttribute("src") || el.getAttribute("data") || "";
    if (src) {
      try {
        pdfEmbeds.push(new URL(src, window.location.href).href);
      } catch {
        pdfEmbeds.push(src);
      }
    }
  }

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
  const { ref, selector, text, focus = false, selectAll = false } = params;

  const queryOneDeep = (sel) => {
    const direct = document.querySelector(sel);
    if (direct) return direct;
    const visit = (root) => {
      const all = root.querySelectorAll ? root.querySelectorAll("*") : [];
      for (const node of all) {
        if (node.shadowRoot) {
          const hit = node.shadowRoot.querySelector(sel);
          if (hit) return hit;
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
      for (const el of root.querySelectorAll(sel)) out.push(el);
      for (const node of root.querySelectorAll("*")) {
        if (node.shadowRoot) visit(node.shadowRoot);
      }
    };
    visit(document);
    return out;
  };

  let el = null;

  if (ref && window.__agRefs instanceof Map) {
    el = window.__agRefs.get(ref) || null;
    if (el && !el.isConnected) el = null;
  }
  if (!el && selector) {
    el = queryOneDeep(selector);
  }
  if (!el && text) {
    const needle = String(text).trim().toLowerCase();
    const candidates = queryAllDeep(
      "button, a, [role='button'], [role='link'], input[type='submit'], input[type='button'], label"
    );
    el =
      candidates.find((c) => (c.innerText || c.value || c.getAttribute("aria-label") || "").trim().toLowerCase() === needle) ||
      candidates.find((c) => (c.innerText || c.value || c.getAttribute("aria-label") || "").trim().toLowerCase().includes(needle)) ||
      null;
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

  if (focus) {
    el.focus();
    if (selectAll) {
      if (typeof el.select === "function") {
        el.select();
      } else if (el.isContentEditable) {
        const range = document.createRange();
        range.selectNodeContents(el);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      }
    }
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
    text: (el.innerText || el.value || el.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim().slice(0, 100),
  };
}

export function pageSelectOption(params = {}) {
  const { ref, selector, value } = params;
  const queryOneDeep = (sel) => {
    const direct = document.querySelector(sel);
    if (direct) return direct;
    const visit = (root) => {
      for (const node of root.querySelectorAll("*")) {
        if (node.shadowRoot) {
          const hit = node.shadowRoot.querySelector(sel);
          if (hit) return hit;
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
    el = window.__agRefs.get(ref) || null;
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
  const queryOneDeep = (sel) => {
    const direct = document.querySelector(sel);
    if (direct) return direct;
    const visit = (root) => {
      for (const node of root.querySelectorAll("*")) {
        if (node.shadowRoot) {
          const hit = node.shadowRoot.querySelector(sel);
          if (hit) return hit;
          const nested = visit(node.shadowRoot);
          if (nested) return nested;
        }
      }
      return null;
    };
    return visit(document);
  };

  const results = [];
  for (const field of fields) {
    let el = null;
    if (field.ref && window.__agRefs instanceof Map) {
      el = window.__agRefs.get(field.ref) || null;
      if (el && !el.isConnected) el = null;
    }
    if (!el && field.selector) el = queryOneDeep(field.selector);
    if (!el) {
      results.push({ target: field.ref || field.selector, ok: false, error: "Not found" });
      continue;
    }

    el.scrollIntoView({ behavior: "instant", block: "center" });
    const r = el.getBoundingClientRect();
    const box = {
      left: Math.round(r.left),
      top: Math.round(r.top),
      width: Math.round(r.width),
      height: Math.round(r.height),
    };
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
      const desired = Boolean(field.value);
      if (Boolean(el.checked) !== desired) {
        el.click();
      }
      el.dispatchEvent(new Event("change", { bubbles: true }));
      results.push({ target: field.ref || field.selector, ok: true, checked: Boolean(el.checked), rect: box });
    } else if (kind === "select") {
      const target = String(field.value);
      const lower = target.toLowerCase();
      const opt =
        Array.from(el.options).find((o) => o.value === target) ||
        Array.from(el.options).find((o) => o.text.trim().toLowerCase() === lower) ||
        Array.from(el.options).find((o) => o.text.trim().toLowerCase().includes(lower));
      if (!opt) {
        results.push({ target: field.ref || field.selector, ok: false, error: `Option "${target}" not found` });
        continue;
      }
      const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, "value")?.set;
      if (setter) setter.call(el, opt.value);
      else el.value = opt.value;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      results.push({ target: field.ref || field.selector, ok: true, value: opt.value, rect: box });
    } else {
      const proto = el.tagName === "TEXTAREA" ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      el.focus();
      if (el.isContentEditable) {
        el.textContent = String(field.value);
      } else if (setter) {
        setter.call(el, String(field.value));
      } else {
        el.value = String(field.value);
      }
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      results.push({ target: field.ref || field.selector, ok: true, rect: box });
    }
  }
  return results;
}

export function pageScroll(params = {}) {
  const { direction, amount = 600, ref, selector } = params;
  const queryOneDeep = (sel) => {
    const direct = document.querySelector(sel);
    if (direct) return direct;
    const visit = (root) => {
      for (const node of root.querySelectorAll("*")) {
        if (node.shadowRoot) {
          const hit = node.shadowRoot.querySelector(sel);
          if (hit) return hit;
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
    let el = ref && window.__agRefs instanceof Map ? window.__agRefs.get(ref) : null;
    if (el && !el.isConnected) el = null;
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

export function pageCheckWait(params = {}) {
  const { selector, text, urlIncludes } = params;
  const queryOneDeep = (sel) => {
    const direct = document.querySelector(sel);
    if (direct) return direct;
    const visit = (root) => {
      for (const node of root.querySelectorAll("*")) {
        if (node.shadowRoot) {
          const hit = node.shadowRoot.querySelector(sel);
          if (hit) return hit;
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
  if (text && !(document.body?.innerText || "").includes(text)) {
    return { matched: false, url: window.location.href };
  }
  return { matched: true, url: window.location.href, title: document.title };
}

export async function pageFetchBlobUrl(url, maxBytes) {
  const res = await fetch(url, { credentials: "include" });
  if (!res.ok) {
    return { ok: false, error: `HTTP ${res.status} fetching ${url}` };
  }
  const buf = await res.arrayBuffer();
  if (buf.byteLength > maxBytes) {
    return { ok: false, error: `PDF exceeds maxBytes (${buf.byteLength} > ${maxBytes})` };
  }
  const bytes = new Uint8Array(buf);
  const parts = [];
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + step)));
  }
  return {
    ok: true,
    mimeType: res.headers.get("content-type") || "application/pdf",
    sizeBytes: buf.byteLength,
    base64: btoa(parts.join("")),
  };
}
