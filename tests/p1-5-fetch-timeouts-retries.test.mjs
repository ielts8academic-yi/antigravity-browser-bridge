import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { createMockChrome } from "./helpers/mock-chrome.mjs";

const require = createRequire(import.meta.url);

function loadRelayDefault() {
  const ts = require("../relay/node_modules/typescript");
  const toolsSrc = fs.readFileSync(path.resolve("relay/src/tools.ts"), "utf8");
  const toolsMod = { exports: {} };
  new Function("module", "exports", ts.transpileModule(toolsSrc, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText)(toolsMod, toolsMod.exports);

  const hubSrc = fs.readFileSync(path.resolve("relay/src/hub.ts"), "utf8");
  const hubMod = { exports: {} };
  globalThis.WebSocketRequestResponsePair = class {
    constructor(a, b) { this.a = a; this.b = b; }
  };
  new Function("require", "module", "exports", ts.transpileModule(hubSrc, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText)(() => ({ DurableObject: class {} }), hubMod, hubMod.exports);

  const idxSrc = fs.readFileSync(path.resolve("relay/src/index.ts"), "utf8");
  const idxMod = { exports: {} };
  new Function("require", "module", "exports", ts.transpileModule(idxSrc, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText)((id) => {
    if (id === "./tools") return toolsMod.exports;
    if (id === "./hub") return hubMod.exports;
    throw new Error(id);
  }, idxMod, idxMod.exports);
  return idxMod.exports.default;
}

function makeWsHarness() {
  let socket;
  const Cls = class {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    constructor() {
      this.readyState = 1;
      this.listeners = new Map();
      this.sent = [];
      socket = this;
      queueMicrotask(() => {
        for (const fn of this.listeners.get("open") || []) fn();
        for (const fn of this.listeners.get("message") || []) {
          fn({ data: JSON.stringify({ type: "auth_ok" }) });
        }
      });
    }
    addEventListener(t, fn) {
      if (!this.listeners.has(t)) this.listeners.set(t, []);
      this.listeners.get(t).push(fn);
    }
    send(d) {
      this.sent.push(JSON.parse(String(d)));
    }
    close() {
      this.readyState = 3;
    }
  };
  return { Cls, getSocket: () => socket };
}

test("P1-5: uploadSingleChunk fails fast on 401/413, retries 503->503->200, deletes orphan blob on partial failure, and fetch_pdf --url isolates active tab", async () => {
  const origFetch = globalThis.fetch;
  const fetchCalls = [];
  let mode = "401";

  const pdfBytes = new Uint8Array(600 * 1024);
  pdfBytes[0] = 0x25; pdfBytes[1] = 0x50; pdfBytes[2] = 0x44; pdfBytes[3] = 0x46;

  globalThis.fetch = async (url, init) => {
    const u = String(url);
    const method = init?.method || "GET";
    fetchCalls.push({ url: u, method, idx: init?.headers?.["X-Chunk-Index"] });

    if (u.includes("example.com/a.pdf")) {
      return new Response(pdfBytes.slice(0, 1024), {
        status: 200,
        headers: { "content-type": "application/pdf" },
      });
    }
    if (u.includes("example.com/big.pdf")) {
      return new Response(pdfBytes, {
        status: 200,
        headers: { "content-type": "application/pdf" },
      });
    }
    if (method === "DELETE") {
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    if (mode === "401") {
      return new Response("unauth", { status: 401 });
    }
    if (mode === "retry503") {
      const chunkCalls = fetchCalls.filter((c) => c.url.includes("/chunk"));
      if (chunkCalls.length <= 2) return new Response("busy", { status: 503 });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    if (mode === "partial413") {
      if (init?.headers?.["X-Chunk-Index"] === "0") {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response("too big", { status: 413 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };

  const mock = createMockChrome({
    localStore: {
      enabled: true,
      relayUrl: "https://relay.example.com",
      token: "tok",
      autoGroupTabs: true,
    },
    tabs: [{ id: 10, windowId: 1, active: true, url: "https://mail.google.com", status: "complete" }],
  });
  globalThis.chrome = mock.chrome;
  const h = makeWsHarness();
  globalThis.WebSocket = h.Cls;

  const sendRpc = (msg) =>
    new Promise((resolve) => {
      for (const fn of mock.listeners.get("runtime.onMessage") || []) fn(msg, {}, resolve);
    });

  await import(`../extension/background.js?p15=${Date.now()}`);
  await new Promise((r) => setTimeout(r, 30));

  const runCmd = async (id, action, params) => {
    const socket = h.getSocket();
    for (const fn of socket.listeners.get("message") || []) {
      await fn({ data: JSON.stringify({ type: "cmd", id, action, params }) });
    }
    return socket.sent.find((m) => m.type === "res" && m.id === id);
  };

  try {
    // 1. 401 fails fast (1 chunk POST) and fetch_pdf --url never touches tabs.query/tabs.group
    fetchCalls.length = 0;
    mode = "401";
    const t0 = Date.now();
    const r401 = await runCmd("c401", "fetch_pdf", { url: "https://example.com/a.pdf" });
    assert.equal(r401.ok, false);
    assert.equal(fetchCalls.filter((c) => c.url.includes("/chunk")).length, 1);
    assert.ok(Date.now() - t0 < 200, "401 must fail fast without retry sleep");
    assert.equal(mock.calls.tabsQuery, 0);
    assert.equal(mock.calls.tabsGroup.length, 0);

    // 2. 503 -> 503 -> 200 retries 3 times and succeeds
    fetchCalls.length = 0;
    mode = "retry503";
    const r503 = await runCmd("c503", "fetch_pdf", { url: "https://example.com/a.pdf" });
    assert.equal(r503.ok, true);
    assert.equal(fetchCalls.filter((c) => c.url.includes("/chunk")).length, 3);

    // 3. Partial upload failure (chunk 0 -> 200, chunk 1 -> 413) triggers orphan DELETE
    fetchCalls.length = 0;
    mode = "partial413";
    const r413 = await runCmd("c413", "fetch_pdf", { url: "https://example.com/big.pdf" });
    assert.equal(r413.ok, false);
    assert.equal(fetchCalls.some((c) => c.method === "DELETE" && c.url.includes("/api/blob/")), true);

    // 4. test_health validates URL protocol before fetch
    const badHealth = await sendRpc({ type: "test_health", relayUrl: "not-a-url", token: "tok" });
    assert.equal(badHealth.ok, false);
    assert.equal(badHealth.status, 0);
    assert.match(badHealth.error, /https:\/\//);
  } finally {
    await sendRpc({ type: "disconnect" });
    globalThis.fetch = origFetch;
  }
});

test("P1-5: relay DELETE /api/blob/:id accepts RELAY_TOKEN or AGENT_TOKEN while GET requires AGENT_TOKEN", async () => {
  const worker = loadRelayDefault();
  const env = {
    RELAY_TOKEN: "ext-secret",
    AGENT_TOKEN: "agent-secret",
    BRIDGE_HUB: {
      idFromName: () => "id",
      get: () => ({
        fetch: async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
      }),
    },
  };

  const delExt = await worker.fetch(
    new Request("https://relay/api/blob/abcd1234", {
      method: "DELETE",
      headers: { Authorization: "Bearer ext-secret" },
    }),
    env
  );
  assert.equal(delExt.status, 200);

  const delAgent = await worker.fetch(
    new Request("https://relay/api/blob/abcd1234", {
      method: "DELETE",
      headers: { Authorization: "Bearer agent-secret" },
    }),
    env
  );
  assert.equal(delAgent.status, 200);

  const getExt = await worker.fetch(
    new Request("https://relay/api/blob/abcd1234", {
      method: "GET",
      headers: { Authorization: "Bearer ext-secret" },
    }),
    env
  );
  assert.equal(getExt.status, 401);

  const getAgent = await worker.fetch(
    new Request("https://relay/api/blob/abcd1234", {
      method: "GET",
      headers: { Authorization: "Bearer agent-secret" },
    }),
    env
  );
  assert.equal(getAgent.status, 200);
});

test("E2E-2 & E2E-3: open_tab skips overlay on stuck loading tab; background screenshot times out cleanly after 2 attempts", async () => {
  let execCount = 0;
  let shotAttempts = 0;
  const mock = createMockChrome({
    localStore: {
      enabled: true,
      relayUrl: "https://relay.example.com",
      token: "tok",
      showAgentCursor: true,
      hideOverlayInScreenshots: false,
      autoGroupTabs: false,
    },
    tabs: [{ id: 55, windowId: 1, active: false, url: "https://example.com", title: "Ex", status: "complete" }],
    executeScriptImpl: async () => {
      execCount++;
      return [{ result: { ok: true } }];
    },
  });
  mock.chrome.debugger.sendCommand = async (_target, method) => {
    if (method === "Page.captureScreenshot") {
      shotAttempts++;
      return new Promise(() => {}); // hang forever
    }
    return {};
  };
  globalThis.chrome = mock.chrome;
  const h = makeWsHarness();
  globalThis.WebSocket = h.Cls;

  const origSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...args) => origSetTimeout(fn, Math.min(ms, 25), ...args);

  const sendRpc = (msg) =>
    new Promise((resolve) => {
      for (const fn of mock.listeners.get("runtime.onMessage") || []) fn(msg, {}, resolve);
    });

  await import(`../extension/background.js?e2e23=${Date.now()}`);
  await origSetTimeout(() => {}, 0);
  await new Promise((r) => origSetTimeout(r, 30));

  try {
    const socket = h.getSocket();
    const runCmd = async (id, action, params) => {
      for (const fn of socket.listeners.get("message") || []) {
        await fn({ data: JSON.stringify({ type: "cmd", id, action, params }) });
      }
      return socket.sent.find((m) => m.type === "res" && m.id === id);
    };

    // Stuck loading tab: waiter times out returning status: "loading", overlay injection skipped
    const openRes = await runCmd("op1", "open_tab", { url: "https://en.wikipedia.org/wiki/Main_Page" });
    assert.equal(openRes.ok, true);
    assert.equal(openRes.data.status, "loading");
    assert.equal(execCount, 0, "showOverlayOnTab must be skipped when finalTab.status === 'loading'");

    // Background screenshot times out twice and returns clear actionable error
    const shotRes = await runCmd("sh1", "screenshot", { tabId: 55 });
    assert.equal(shotRes.ok, false);
    assert.equal(shotAttempts, 2, "must retry once after first screenshot timeout");
    assert.match(shotRes.error, /throttled the hidden tab's compositor/);
  } finally {
    globalThis.setTimeout = origSetTimeout;
    await sendRpc({ type: "disconnect" });
  }
});
