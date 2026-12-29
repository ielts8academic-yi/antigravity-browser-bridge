import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createMockChrome } from "./helpers/mock-chrome.mjs";
import { loadPageHelpers } from "./helpers/load-page-helpers.mjs";
import { pageResolveTarget, pageWaitForCondition } from "../extension/page-tools.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pageToolsSrc = fs.readFileSync(path.resolve(__dirname, "../extension/page-tools.js"), "utf8");

test("P2-2: page-tools.js has zero duplicated queryOneDeep definitions", () => {
  const matches = pageToolsSrc.match(/const queryOneDeep\s*=/g) || [];
  assert.equal(matches.length, 0, `expected 0 duplicated queryOneDeep definitions, found ${matches.length}`);
});

test("P2-2: page-helpers.js injection is idempotent", () => {
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  globalThis.window = { location: { href: "https://example.com/", origin: "https://example.com" } };
  globalThis.document = { querySelector: () => null, querySelectorAll: () => [] };
  try {
    const first = loadPageHelpers();
    const second = loadPageHelpers();
    assert.ok(first);
    assert.equal(first, second, "second execution must keep identical window.__agPageHelpers object");
    assert.equal(globalThis.window.__agPageHelpersVersion, 1);
  } finally {
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
  }
});

test("P2-2: invalid CSS selector returns clean structured error without throwing", async () => {
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  globalThis.window = { location: { href: "https://example.com/", origin: "https://example.com" } };
  globalThis.document = {
    title: "Test",
    documentElement: {},
    querySelector(sel) {
      if (sel.includes("[[[")) {
        throw new SyntaxError(`'${sel}' is not a valid selector.`);
      }
      return null;
    },
    querySelectorAll() {
      return [];
    },
  };
  loadPageHelpers();
  try {
    const res = pageResolveTarget({ selector: "div[[[broken" });
    assert.equal(res.found, false);
    assert.match(res.error, /Invalid CSS selector/);

    const waitRes = await pageWaitForCondition({ selector: "div[[[broken", sliceMs: 300 });
    assert.equal(waitRes.matched, false);
    assert.match(waitRes.error, /Invalid CSS selector/);
  } finally {
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
  }
});

test("P2-2: execPageTool injects page-helpers.js once and self-heals on __agNeedsHelpers", async () => {
  let injectCount = 0;
  let funcCalls = 0;
  const mock = createMockChrome({
    localStore: { enabled: false },
    executeScriptImpl: async ({ files, func }) => {
      if (Array.isArray(files) && files.includes("page-helpers.js")) {
        injectCount++;
        return [{ result: undefined }];
      }
      if (func) {
        funcCalls++;
        if (funcCalls === 2) {
          // Simulate silent bfcache/navigation wiping window.__agPageHelpers
          return [{ result: { __agNeedsHelpers: true } }];
        }
        return [{ result: { ok: true, call: funcCalls } }];
      }
      return [{ result: { ok: true } }];
    },
  });
  globalThis.chrome = mock.chrome;
  globalThis.WebSocket = class {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    addEventListener() {}
    close() {}
  };

  const bg = await import(`../extension/background.js?p2_2=${Date.now()}`);
  try {
    const dummy = () => ({ ok: true });
    const r1 = await bg.execPageTool(77, dummy, [], { timeoutMs: 5000 });
    assert.deepEqual(r1, { ok: true, call: 1 });
    assert.equal(injectCount, 1);

    // Second call skips injection, hits __agNeedsHelpers, auto-reinjects, and retries
    const r2 = await bg.execPageTool(77, dummy, [], { timeoutMs: 5000 });
    assert.deepEqual(r2, { ok: true, call: 3 });
    assert.equal(injectCount, 2);

    // Verify helper injection was tracked cleanly for tab 77 and cleared on loading
    mock.emit("tabs.onUpdated", 77, { status: "loading" });
    await bg.execPageTool(77, dummy, [], { timeoutMs: 5000 });
    assert.equal(injectCount, 3);
  } finally {
    await new Promise((resolve) => {
      for (const fn of mock.listeners.get("runtime.onMessage") || []) {
        fn({ type: "disconnect" }, {}, resolve);
      }
    });
  }
});
