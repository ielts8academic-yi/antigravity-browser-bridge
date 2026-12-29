import test from "node:test";
import assert from "node:assert/strict";
import { loadPageHelpers } from "./helpers/load-page-helpers.mjs";
import {
  pageSnapshot,
  pageResolveTarget,
  pageFindPdfEmbeds,
  pageWaitForCondition,
} from "../extension/page-tools.js";

function createElement({
  tagName = "DIV",
  attrs = {},
  textContent = "",
  hidden = false,
  rect = { left: 10, top: 10, width: 100, height: 30, right: 110, bottom: 40 },
  visible = true,
  shadowRoot = null,
  style = {},
} = {}) {
  let rectCalls = 0;
  let innerTextCalls = 0;
  const el = {
    tagName: tagName.toUpperCase(),
    id: attrs.id || "",
    href: attrs.href || "",
    type: attrs.type || "",
    value: attrs.value || "",
    disabled: Boolean(attrs.disabled),
    hidden,
    isConnected: true,
    shadowRoot,
    style,
    textContent,
    get innerText() {
      innerTextCalls++;
      return textContent;
    },
    getAttribute(k) {
      return k in attrs ? attrs[k] : null;
    },
    checkVisibility() {
      return visible && !hidden && style.display !== "none" && style.visibility !== "hidden";
    },
    getBoundingClientRect() {
      rectCalls++;
      return rect;
    },
    getRootNode() {
      return globalThis.document;
    },
    scrollIntoView() {},
    focus() {},
    getRectCalls: () => rectCalls,
    getInnerTextCalls: () => innerTextCalls,
  };
  return el;
}

function makeQueryRoot(elements) {
  let starCalls = 0;
  const matchOne = (el, part) => {
    const p = part.trim();
    if (!p) return false;
    if (p === "*") return true;
    if (p === "h1" || p === "h2" || p === "h3") return el.tagName.toLowerCase() === p;
    if (p === "a[href]") return el.tagName === "A" && Boolean(el.getAttribute("href"));
    if (p === "button") return el.tagName === "BUTTON";
    if (p === "input:not([type='hidden'])") {
      return el.tagName === "INPUT" && el.getAttribute("type") !== "hidden";
    }
    if (p === "select" || p === "textarea") return el.tagName.toLowerCase() === p;
    if (p === "embed[type*='pdf']") {
      return el.tagName === "EMBED" && (el.getAttribute("type") || "").includes("pdf");
    }
    if (p === "embed[src*='.pdf']") {
      return el.tagName === "EMBED" && (el.getAttribute("src") || "").includes(".pdf");
    }
    if (p === "object[type*='pdf']") {
      return el.tagName === "OBJECT" && (el.getAttribute("type") || "").includes("pdf");
    }
    if (p === "iframe[src*='.pdf']") {
      return el.tagName === "IFRAME" && (el.getAttribute("src") || "").includes(".pdf");
    }
    if (p.startsWith("#")) return el.id === p.slice(1);
    return false;
  };
  return {
    querySelectorAll(sel) {
      if (sel === "*") {
        starCalls++;
        return elements;
      }
      const parts = sel.split(",");
      return elements.filter((el) => parts.some((p) => matchOne(el, p)));
    },
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    },
    getStarCalls: () => starCalls,
  };
}

test("P0-3: pageSnapshot runs querySelectorAll('*') once, skips overlay host, filters visible before cap, and avoids duplicate getBoundingClientRect", () => {
  const overlayBtn = createElement({ tagName: "BUTTON", textContent: "Overlay Button" });
  const overlayShadow = makeQueryRoot([overlayBtn]);
  const overlayHost = createElement({
    tagName: "DIV",
    attrs: { id: "__ag_agent_overlay_host__" },
    shadowRoot: overlayShadow,
  });

  const hiddenButtons = Array.from({ length: 700 }, (_, i) =>
    createElement({
      tagName: "BUTTON",
      textContent: `Hidden ${i}`,
      hidden: true,
      visible: false,
      rect: { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 },
    })
  );
  const visibleButtons = Array.from({ length: 10 }, (_, i) =>
    createElement({
      tagName: "BUTTON",
      textContent: `Visible ${i}`,
      hidden: false,
      visible: true,
    })
  );
  const filler = Array.from({ length: 4290 }, () => createElement({ tagName: "SPAN" }));
  const elements = [overlayHost, ...hiddenButtons, ...visibleButtons, ...filler];

  const root = makeQueryRoot(elements);
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  globalThis.window = {
    innerWidth: 1280,
    innerHeight: 800,
    scrollY: 0,
    location: { href: "https://example.com/" },
  };
  globalThis.document = {
    title: "Test",
    documentElement: { scrollHeight: 1200 },
    body: { innerText: "Hello world", textContent: "Hello world" },
    ...root,
  };
  // Keep method bound to root for starCalls counter
  globalThis.document.querySelectorAll = (sel) => root.querySelectorAll(sel);
  globalThis.document.querySelector = (sel) => root.querySelector(sel);
  loadPageHelpers();

  try {
    const snap = pageSnapshot();
    assert.equal(root.getStarCalls(), 1, "querySelectorAll('*') must run only 1 time");
    assert.equal(overlayShadow.getStarCalls(), 0, "must skip #__ag_agent_overlay_host__");
    assert.equal(snap.interactive.length, 10, "must capture all 10 visible buttons after 700 hidden buttons");
    for (const btn of visibleButtons) {
      assert.equal(btn.getRectCalls(), 1, "getBoundingClientRect must be called once per interactive element");
      assert.equal(btn.getInnerTextCalls(), 0, "labels must use textContent, not innerText");
    }
    // WeakRef unwrapping via pageResolveTarget
    const stored = globalThis.window.__agRefs.get("e1");
    if (typeof WeakRef === "function") {
      assert.ok(stored instanceof WeakRef, "window.__agRefs should store WeakRef");
    }
    const target = pageResolveTarget({ ref: "e1" });
    assert.equal(target.found, true);
    assert.equal(target.text, "Visible 0");
  } finally {
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
  }
});

test("P0-3: pageFindPdfEmbeds finds PDF embed without reading body.innerText", () => {
  let innerTextReads = 0;
  const embed = createElement({
    tagName: "EMBED",
    attrs: { type: "application/pdf", src: "/docs/report.pdf" },
  });
  const root = makeQueryRoot([embed]);
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  globalThis.window = { location: { href: "https://example.com/viewer" } };
  globalThis.document = {
    body: {
      get innerText() {
        innerTextReads++;
        return "";
      },
    },
    querySelectorAll: (s) => root.querySelectorAll(s),
  };
  loadPageHelpers();
  try {
    const embeds = pageFindPdfEmbeds();
    assert.deepEqual(embeds, ["https://example.com/docs/report.pdf"]);
    assert.equal(innerTextReads, 0);
  } finally {
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
  }
});

test("P0-3: pageWaitForCondition skips innerText on text miss and disconnects MutationObserver", async () => {
  let innerTextReads = 0;
  let disconnected = false;
  let observed = false;

  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const prevMO = globalThis.MutationObserver;

  globalThis.window = { location: { href: "https://example.com/" } };
  globalThis.document = {
    title: "Static Page",
    documentElement: {},
    body: {
      textContent: "Only existing page text",
      get innerText() {
        innerTextReads++;
        return "Only existing page text";
      },
    },
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  loadPageHelpers();
  globalThis.MutationObserver = class {
    observe() {
      observed = true;
    }
    disconnect() {
      disconnected = true;
    }
  };

  try {
    const res = await pageWaitForCondition({ text: "NeverAppears", sliceMs: 300 });
    assert.equal(res.matched, false);
    assert.equal(innerTextReads, 0, "innerText getter must not be invoked on textContent miss");
    assert.equal(observed, true);
    assert.equal(disconnected, true, "MutationObserver must disconnect cleanly");
  } finally {
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
    globalThis.MutationObserver = prevMO;
  }
});
