import test from "node:test";
import assert from "node:assert/strict";
import { createMockChrome } from "./helpers/mock-chrome.mjs";
import { loadPageHelpers } from "./helpers/load-page-helpers.mjs";
import { pageFillForm, pageSnapshot, pageFindPdfEmbeds } from "../extension/page-tools.js";

test("P2-3: computeTopLevelRect adds ancestor iframe position, border, and padding", () => {
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;

  const topWin = {
    location: { href: "https://app.example.com/", origin: "https://app.example.com" },
    getComputedStyle() {
      return { borderLeftWidth: "2px", paddingLeft: "4px", borderTopWidth: "0px", paddingTop: "0px" };
    },
  };
  topWin.top = topWin;

  const iframeEl = {
    tagName: "IFRAME",
    ownerDocument: { defaultView: topWin },
    getBoundingClientRect: () => ({ left: 100, top: 150, width: 500, height: 400 }),
    scrollIntoView() {},
  };

  const iframeWin = {
    frameElement: iframeEl,
    getComputedStyle: () => ({}),
  };

  const btn = {
    tagName: "BUTTON",
    ownerDocument: { defaultView: iframeWin },
    getBoundingClientRect: () => ({ left: 20, top: 30, width: 80, height: 30 }),
    scrollIntoView() {},
  };

  globalThis.window = topWin;
  globalThis.document = { querySelector: () => null, querySelectorAll: () => [] };
  const H = loadPageHelpers();
  try {
    const r = H.computeTopLevelRect(btn);
    assert.equal(r.left, 126);
    assert.equal(r.top, 180);
    assert.equal(Math.round(r.left + r.width / 2), 166);
    assert.equal(Math.round(r.top + r.height / 2), 195);
  } finally {
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
  }
});

test("P2-3: pageFillForm uses iframe ownerDocument.defaultView prototype setter without Illegal invocation", () => {
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;

  class TopInput {
    get value() {
      return this._v || "";
    }
    set value(_) {
      throw new TypeError("Illegal invocation (wrong realm)");
    }
  }
  class IframeInput {
    get value() {
      return this._v || "";
    }
    set value(v) {
      this._v = v;
    }
  }

  const iframeWin = {
    HTMLInputElement: IframeInput,
    Event: globalThis.Event,
    InputEvent: globalThis.InputEvent,
  };

  const iframeInput = Object.create(IframeInput.prototype);
  Object.assign(iframeInput, {
    tagName: "INPUT",
    type: "text",
    isConnected: true,
    ownerDocument: { defaultView: iframeWin },
    focus() {},
    scrollIntoView() {},
    getBoundingClientRect: () => ({ left: 10, top: 20, width: 120, height: 24 }),
    dispatchEvent() {},
    getAttribute: (k) => (k === "type" ? "text" : null),
  });

  const iframeDoc = {
    documentElement: {},
    querySelector: (s) => (s === "#iframe-name" ? iframeInput : null),
    querySelectorAll: () => [],
  };
  iframeWin.frameElement = {
    tagName: "IFRAME",
    ownerDocument: { defaultView: null },
    getBoundingClientRect: () => ({ left: 50, top: 60, width: 300, height: 200 }),
    scrollIntoView() {},
  };

  const topWin = {
    HTMLInputElement: TopInput,
    location: { href: "https://app.example.com/", origin: "https://app.example.com" },
    getComputedStyle: () => ({ borderLeftWidth: "0px", paddingLeft: "0px", borderTopWidth: "0px", paddingTop: "0px" }),
    __agRefs: new Map(),
  };
  topWin.top = topWin;
  iframeWin.frameElement.ownerDocument.defaultView = topWin;

  const iframeEl = {
    tagName: "IFRAME",
    id: "",
    contentDocument: iframeDoc,
    ownerDocument: { defaultView: topWin },
    getBoundingClientRect: () => ({ left: 50, top: 60, width: 300, height: 200 }),
  };

  globalThis.window = topWin;
  globalThis.document = {
    querySelector: () => null,
    querySelectorAll: (s) => (s === "*" ? [iframeEl] : []),
  };
  loadPageHelpers();
  try {
    const res = pageFillForm([{ selector: "#iframe-name", value: "Alice" }]);
    assert.equal(res[0].ok, true);
    assert.equal(iframeInput._v, "Alice");
    assert.equal(res[0].rect.left, 60);
    assert.equal(res[0].rect.top, 80);
  } finally {
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
  }
});

test("P2-3: pageSnapshot reports inFrame and crossOriginFrames, pageFindPdfEmbeds detects data: PDFs", () => {
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;

  const topWin = {
    innerWidth: 1280,
    innerHeight: 800,
    scrollY: 0,
    location: { href: "https://app.example.com/", origin: "https://app.example.com" },
    getComputedStyle: () => ({ borderLeftWidth: "0px", paddingLeft: "0px", borderTopWidth: "0px", paddingTop: "0px" }),
  };
  topWin.top = topWin;

  const frameBtn = {
    tagName: "BUTTON",
    id: "",
    hidden: false,
    disabled: false,
    style: {},
    textContent: "Frame Button",
    getAttribute: () => null,
    checkVisibility: () => true,
    getBoundingClientRect: () => ({ left: 5, top: 5, right: 85, bottom: 35, width: 80, height: 30 }),
    getRootNode: () => iframeDoc,
  };
  const iframeDoc = {
    documentElement: {},
    body: { innerText: "Inside frame" },
    querySelectorAll: (sel) => (sel === "*" ? [frameBtn] : sel.includes("button") ? [frameBtn] : []),
    querySelector: () => null,
  };
  const sameOriginIframe = {
    tagName: "IFRAME",
    id: "",
    contentDocument: iframeDoc,
    getAttribute: () => "https://app.example.com/frame",
    getBoundingClientRect: () => ({ left: 10, top: 10, width: 300, height: 200 }),
  };
  const crossOriginIframe = {
    tagName: "IFRAME",
    id: "",
    get contentDocument() {
      throw new Error("SecurityError");
    },
    getAttribute: (k) => (k === "src" ? "https://other.example.org/widget" : null),
  };
  const dataEmbed = {
    tagName: "EMBED",
    id: "",
    getAttribute: (k) => (k === "src" ? "data:application/pdf;base64,JVBERi0xLjQK" : null),
  };

  globalThis.window = topWin;
  globalThis.document = {
    title: "Frames",
    documentElement: { scrollHeight: 800 },
    body: { innerText: "Main" },
    querySelectorAll: (sel) => {
      if (sel === "*") return [sameOriginIframe, crossOriginIframe, dataEmbed];
      if (sel.includes("data:application/pdf")) return [dataEmbed];
      return [];
    },
    querySelector: () => null,
  };
  loadPageHelpers();
  try {
    const snap = pageSnapshot();
    assert.equal(snap.interactive.length, 1);
    assert.equal(snap.interactive[0].inFrame, true);
    assert.deepEqual(snap.crossOriginFrames, [{ src: "https://other.example.org/widget" }]);
    assert.deepEqual(snap.pdfEmbeds, ["data:application/pdf;base64,JVBERi0xLjQK"]);
    assert.deepEqual(pageFindPdfEmbeds(), ["data:application/pdf;base64,JVBERi0xLjQK"]);
  } finally {
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
  }
});

test("P2-3: fetch_pdf validates data:application/pdf;base64 URIs (valid, fake header, oversized)", async () => {
  const uploadedBodies = [];
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).includes("/chunk")) {
      uploadedBodies.push(init.body);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    return new Response("{}", { status: 200 });
  };

  const mock = createMockChrome({
    localStore: {
      enabled: true,
      relayUrl: "https://relay.example.com",
      token: "tok",
      showAgentCursor: false,
      autoGroupTabs: false,
    },
    tabs: [{ id: 15, windowId: 1, active: true, url: "https://example.com/viewer", status: "complete" }],
  });
  globalThis.chrome = mock.chrome;

  let activeSocket = null;
  let lastRes = null;
  globalThis.WebSocket = class {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    constructor() {
      this.readyState = 1;
      this.listeners = new Map();
      activeSocket = this;
      queueMicrotask(() => {
        for (const fn of this.listeners.get("open") || []) fn();
        for (const fn of this.listeners.get("message") || []) {
          fn({ data: JSON.stringify({ type: "auth_ok", room: "default" }) });
        }
      });
    }
    addEventListener(t, fn) {
      if (!this.listeners.has(t)) this.listeners.set(t, []);
      this.listeners.get(t).push(fn);
    }
    send(data) {
      lastRes = JSON.parse(data);
    }
    close() {}
  };

  await import(`../extension/background.js?p2_3=${Date.now()}`);
  await new Promise((r) => setTimeout(r, 25));

  const runCmd = async (id, params) => {
    lastRes = null;
    for (const fn of activeSocket.listeners.get("message") || []) {
      await fn({ data: JSON.stringify({ type: "cmd", id, action: "fetch_pdf", params }) });
    }
    await new Promise((r) => setTimeout(r, 20));
    return lastRes;
  };

  try {
    // 1. Valid PDF
    const validPdf = btoa("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF");
    const rOk = await runCmd("d1", {
      tabId: 15,
      url: `data:application/pdf;base64,${validPdf}`,
    });
    assert.equal(rOk.ok, true);
    assert.equal(rOk.data.isPdf, true);
    assert.equal(rOk.data.sourceUrl, "data:application/pdf;base64,...");
    assert.equal(uploadedBodies.length, 1);

    // 2. Fake non-PDF data URI
    const fakePdf = btoa("<html>not a pdf</html>");
    const rFake = await runCmd("d2", {
      tabId: 15,
      url: `data:application/pdf;base64,${fakePdf}`,
    });
    assert.equal(rFake.ok, false);
    assert.match(rFake.error, /missing %PDF header/);

    // 3. Oversized data URI rejected before full decode (maxBytes = 1024)
    const bigB64 = "A".repeat(2000);
    const rBig = await runCmd("d3", {
      tabId: 15,
      url: `data:application/pdf;base64,${bigB64}`,
      maxBytes: 1024,
    });
    assert.equal(rBig.ok, false);
    assert.match(rBig.error, /exceeding maxBytes/);
  } finally {
    globalThis.fetch = prevFetch;
    await new Promise((resolve) => {
      for (const fn of mock.listeners.get("runtime.onMessage") || []) {
        fn({ type: "disconnect" }, {}, resolve);
      }
    });
  }
});
