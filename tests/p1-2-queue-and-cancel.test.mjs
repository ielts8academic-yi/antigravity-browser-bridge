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
  }).outputText)(() => ({
    DurableObject: class {
      constructor(ctx, env) {
        this.ctx = ctx;
        this.env = env;
      }
    },
  }), hubMod, hubMod.exports);

  const idxSrc = fs.readFileSync(path.resolve("relay/src/index.ts"), "utf8");
  const idxMod = { exports: {} };
  new Function("require", "module", "exports", ts.transpileModule(idxSrc, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText)((id) => {
    if (id === "./tools") return toolsMod.exports;
    if (id === "./hub") return hubMod.exports;
    throw new Error(id);
  }, idxMod, idxMod.exports);
  return { worker: idxMod.exports.default, BridgeHub: hubMod.exports.BridgeHub };
}

test("P1-2: same-tab commands serialize FIFO, errors do not poison queue, cross-tab & get_status stay non-blocking, cancel aborts active & skips queued", async () => {
  const events = [];
  const mock = createMockChrome({
    localStore: {
      enabled: true,
      relayUrl: "https://relay.example.com",
      token: "tok",
      showAgentCursor: false,
      autoGroupTabs: false,
    },
    tabs: [
      { id: 10, windowId: 1, active: true, url: "https://example.com/a", status: "complete" },
      { id: 20, windowId: 1, active: false, url: "https://example.com/b", status: "complete" },
    ],
    executeScriptImpl: async ({ target, func, args }) => {
      const fnName = func?.name;
      if (fnName === "pageSnapshot") {
        events.push(`start:${target.tabId}`);
        if (target.tabId === 10 && args[0]?.maxTextChars === 1111) {
          await new Promise((r) => setTimeout(r, 80));
          events.push("end:10:fail");
          throw new Error("boom in A");
        }
        if (target.tabId === 10 && args[0]?.maxTextChars === 2222) {
          await new Promise((r) => setTimeout(r, 10));
          events.push("end:10:ok");
          return [{ result: { title: "B" } }];
        }
        if (target.tabId === 20) {
          await new Promise((r) => setTimeout(r, 10));
          events.push("end:20:ok");
          return [{ result: { title: "T20" } }];
        }
      }
      if (fnName === "pageWaitForCondition") {
        events.push(`waitSlice:${target.tabId}`);
        await new Promise((r) => setTimeout(r, 150));
        return [{ result: { matched: false, url: "https://example.com/a" } }];
      }
      return [{ result: { ok: true } }];
    },
  });
  globalThis.chrome = mock.chrome;

  let socket;
  globalThis.WebSocket = class {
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

  const sendRpc = (msg) =>
    new Promise((resolve) => {
      for (const fn of mock.listeners.get("runtime.onMessage") || []) fn(msg, {}, resolve);
    });

  const emitWs = (msg) => {
    for (const fn of socket.listeners.get("message") || []) {
      fn({ data: JSON.stringify(msg) });
    }
  };

  await import(`../extension/background.js?p12=${Date.now()}`);
  await new Promise((r) => setTimeout(r, 30));

  try {
    // 1. Same-tab FIFO (A fails after 80ms, B runs only after A finishes) + cross-tab & get_status non-blocking
    emitWs({ type: "cmd", id: "A", action: "get_page_content", params: { tabId: 10, maxTextChars: 1111 } });
    emitWs({ type: "cmd", id: "B", action: "get_page_content", params: { tabId: 10, maxTextChars: 2222 } });
    emitWs({ type: "cmd", id: "T20", action: "get_page_content", params: { tabId: 20 } });
    emitWs({ type: "cmd", id: "ST", action: "get_status", params: {} });

    await new Promise((r) => setTimeout(r, 150));

    assert.ok(events.indexOf("start:10") < events.indexOf("end:10:fail"));
    const secondStart10 = events.indexOf("start:10", events.indexOf("start:10") + 1);
    assert.ok(secondStart10 > events.indexOf("end:10:fail"), "B must start only after A ends");
    assert.ok(events.indexOf("end:20:ok") < events.indexOf("end:10:fail"), "tab 20 must not wait for tab 10");

    const resA = socket.sent.find((m) => m.id === "A");
    const resB = socket.sent.find((m) => m.id === "B");
    const resST = socket.sent.find((m) => m.id === "ST");
    assert.equal(resA.ok, false);
    assert.equal(resB.ok, true);
    assert.equal(resST.ok, true);

    // 2. Cancel active wait_for and skip queued command behind it
    events.length = 0;
    const waitStarted = Date.now();
    emitWs({ type: "cmd", id: "W1", action: "wait_for", params: { tabId: 10, text: "never", timeoutMs: 15000 } });
    emitWs({ type: "cmd", id: "Q2", action: "get_page_content", params: { tabId: 10, maxTextChars: 2222 } });
    await new Promise((r) => setTimeout(r, 30));
    emitWs({ type: "cancel", id: "Q2", reason: "timeout" });
    emitWs({ type: "cancel", id: "W1", reason: "timeout" });
    await new Promise((r) => setTimeout(r, 40));

    assert.ok(Date.now() - waitStarted < 500, "cancel should abort wait_for promptly");
    assert.equal(events.filter((e) => e === "waitSlice:10").length, 1, "no further wait_for slices after cancel");
    assert.equal(events.includes("start:10"), false, "queued Q2 must never execute after being aborted");
  } finally {
    await sendRpc({ type: "disconnect" });
  }
});

test("P1-2: MCP batch runs sequentially and rejects batches > 20 items with HTTP 400", async () => {
  const { worker } = loadRelayDefault();
  const order = [];
  const env = {
    RELAY_TOKEN: "rtok",
    BRIDGE_HUB: {
      idFromName: () => "id",
      get: () => ({
        async fetch(req, init) {
          const url = typeof req === "string" ? req : req.url;
          if (url.includes("/internal/command")) {
            const body = JSON.parse(init?.body ?? req.body);
            order.push(`start:${body.action}`);
            await new Promise((r) => setTimeout(r, body.action === "list_tabs" ? 30 : 5));
            order.push(`end:${body.action}`);
            return new Response(JSON.stringify({ ok: true, data: { action: body.action } }), { status: 200 });
          }
          return new Response(JSON.stringify({ connected: true }), { status: 200 });
        },
      }),
    },
  };

  // Batch > 20 rejected
  const tooMany = Array.from({ length: 21 }, (_, i) => ({
    jsonrpc: "2.0",
    id: i,
    method: "ping",
  }));
  const res400 = await worker.fetch(
    new Request("https://relay/mcp", {
      method: "POST",
      headers: { Authorization: "Bearer rtok", "Content-Type": "application/json" },
      body: JSON.stringify(tooMany),
    }),
    env
  );
  assert.equal(res400.status, 400);

  // Batch of 2 executes strictly sequentially
  const batch = [
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "browser_list_tabs", arguments: {} } },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "browser_detach_debugger", arguments: {} } },
  ];
  const resOk = await worker.fetch(
    new Request("https://relay/mcp", {
      method: "POST",
      headers: { Authorization: "Bearer rtok", "Content-Type": "application/json" },
      body: JSON.stringify(batch),
    }),
    env
  );
  assert.equal(resOk.status, 200);
  assert.deepEqual(order, [
    "start:list_tabs",
    "end:list_tabs",
    "start:detach_debugger",
    "end:detach_debugger",
  ]);
});

test("E2E-1: hub.ts filters evicted/closing sockets (no post-eviction send error), maps closed socket to 503, and ignores late res for consecutiveTimeouts", async () => {
  const { BridgeHub } = loadRelayDefault();
  let closeCalls = [];
  const deadWs = {
    readyState: 1,
    att: { authenticated: true, room: "default", connectedAt: 1000, lastSeen: 1000, authDeadline: 999999 },
    deserializeAttachment() { return this.att; },
    serializeAttachment(v) { this.att = v; },
    send(data) {
      if (this.closed) throw new Error("Can't call WebSocket send() after close().");
      const msg = JSON.parse(data);
      this.lastSent = msg;
    },
    close(code, reason) {
      this.closed = true;
      closeCalls.push({ code, reason });
      // Intentionally leave readyState = 1 to simulate async DO closing window
    },
  };

  const ctx = {
    storage: { sql: { exec: () => ({ toArray: () => [] }) }, async setAlarm() {} },
    setWebSocketAutoResponse() {},
    blockConcurrencyWhile(fn) { return fn(); },
    getWebSockets: () => [deadWs],
  };

  const hub = new BridgeHub(ctx, { RELAY_TOKEN: "tok" });

  // Late unmatched response must NOT prevent 2-strike eviction
  const origSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn) => origSetTimeout(fn, 15);
  try {
    const r1 = await hub.fetch(new Request("https://hub/internal/command", {
      method: "POST",
      body: JSON.stringify({ action: "screenshot", params: {}, timeoutMs: 1000 }),
    }));
    assert.equal(r1.status, 504);
    assert.equal(deadWs.lastSent.type, "cancel", "timeout must emit cancel frame");

    // Send late response for unknown id
    await hub.webSocketMessage(deadWs, JSON.stringify({ type: "res", id: "stale-id", ok: true, data: {} }));

    // Second timeout should STILL evict (because stale-id did not reset consecutiveTimeouts)
    const r2 = await hub.fetch(new Request("https://hub/internal/command", {
      method: "POST",
      body: JSON.stringify({ action: "screenshot", params: {}, timeoutMs: 1000 }),
    }));
    assert.equal(r2.status, 504);
    assert.equal(closeCalls.length, 1);
    assert.equal(closeCalls[0].code, 4002);

    // Immediate next command must return 503 (never throw "Can't call WebSocket send() after close().")
    const r3 = await hub.fetch(new Request("https://hub/internal/command", {
      method: "POST",
      body: JSON.stringify({ action: "list_tabs", params: {} }),
    }));
    assert.equal(r3.status, 503);
    const body3 = await r3.json();
    assert.match(body3.error, /No browser extension connected/);
  } finally {
    globalThis.setTimeout = origSetTimeout;
  }
});
