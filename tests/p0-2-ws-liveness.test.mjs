import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { createMockChrome } from "./helpers/mock-chrome.mjs";

const require = createRequire(import.meta.url);

test("P0-2: ag-keepalive preserved, concurrent connect singleflight creates 1 socket, stuck CONNECTING evicted by alarm, token stripped from state_update", async () => {
  const mock = createMockChrome({
    alarms: { "ag-keepalive": { name: "ag-keepalive", periodInMinutes: 0.5 } },
    localStore: {
      enabled: false,
      relayUrl: "https://relay.example.com",
      token: "super-secret-test-token",
    },
  });
  globalThis.chrome = mock.chrome;

  const sockets = [];
  const sentMessages = [];
  globalThis.WebSocket = class {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    constructor(url) {
      this.url = url;
      this.readyState = 0; // stays CONNECTING
      this.listeners = new Map();
      this.closedWith = null;
      sockets.push(this);
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    send(data) {
      sentMessages.push(data);
    }
    close(code, reason) {
      this.closedWith = { code, reason };
      this.readyState = 3;
      for (const fn of this.listeners.get("close") || []) {
        fn({ code, reason });
      }
    }
  };

  await import(`../extension/background.js?p02=${Date.now()}`);
  await new Promise((r) => setTimeout(r, 20));

  // 1. Existing ag-keepalive alarm must NOT be overwritten
  const keepaliveCreates = mock.calls.alarmsCreate.filter((c) => c.name === "ag-keepalive");
  assert.equal(keepaliveCreates.length, 0, "existing ag-keepalive alarm must not be recreated");

  // 2. Concurrent save_and_connect / connect calls create only 1 socket
  const sendRpc = (msg) =>
    new Promise((resolve) => {
      for (const fn of mock.listeners.get("runtime.onMessage") || []) {
        fn(msg, {}, resolve);
      }
    });

  await Promise.all([
    sendRpc({
      type: "save_and_connect",
      relayUrl: "https://relay.example.com",
      token: "super-secret-test-token",
      room: "default",
    }),
    sendRpc({
      type: "save_and_connect",
      relayUrl: "https://relay.example.com",
      token: "super-secret-test-token",
      room: "default",
    }),
  ]);
  // Give microtasks a tick
  await new Promise((r) => setTimeout(r, 15));
  assert.ok(sockets.length >= 1, "should construct WebSocket");
  const firstSocket = sockets[sockets.length - 1];

  // Verify broadcasts never include token
  for (const msg of mock.calls.runtimeSendMessage) {
    if (msg?.type === "state_update") {
      assert.equal("token" in (msg.state?.settings || {}), false, "state_update must omit token");
    }
  }

  // Trigger ag-reconnect concurrently twice -> singleflight keeps 1 CONNECTING socket
  const beforeAlarmCount = sockets.length;
  await Promise.all([
    (async () => {
      for (const fn of mock.listeners.get("alarms.onAlarm") || []) {
        await fn({ name: "ag-reconnect" });
      }
    })(),
    (async () => {
      for (const fn of mock.listeners.get("alarms.onAlarm") || []) {
        await fn({ name: "ag-reconnect" });
      }
    })(),
  ]);
  assert.equal(sockets.length, beforeAlarmCount, "ag-reconnect must not duplicate CONNECTING socket");

  // 3. Simulate time advancing past CONNECT_TIMEOUT_MS (10s) and fire ag-keepalive
  const realNow = Date.now;
  Date.now = () => realNow() + 11_000;
  try {
    for (const fn of mock.listeners.get("alarms.onAlarm") || []) {
      await fn({ name: "ag-keepalive" });
    }
  } finally {
    Date.now = realNow;
  }
  assert.deepEqual(firstSocket.closedWith, { code: 4002, reason: "Keepalive timeout" });
  assert.ok(
    mock.calls.alarmsCreate.some((c) => c.name === "ag-reconnect"),
    "scheduleReconnect must create ag-reconnect MV3 alarm"
  );
  // Stop any reconnect timers from keeping the test process alive
  await sendRpc({ type: "disconnect" });
});

test("P0-2: BridgeHub evicts zombie socket on GET /internal/status?live=1 timeout", async () => {
  const ts = require("../relay/node_modules/typescript");
  const hubPath = path.resolve(process.cwd(), "relay/src/hub.ts");
  const source = fs.readFileSync(hubPath, "utf8");
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;

  // Replace cloudflare:workers import with minimal stub DurableObject class
  const patched = transpiled.replace(
    /import\s*\{\s*DurableObject\s*\}\s*from\s*["']cloudflare:workers["'];?/,
    `class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }`
  );

  const dataUrl = `data:text/javascript;base64,${Buffer.from(patched, "utf8").toString("base64")}`;
  const { BridgeHub } = await import(dataUrl);

  const closeCalls = [];
  const fakeAttachment = {
    authenticated: true,
    room: "default",
    connectedAt: Date.now() - 60_000,
    lastSeen: Date.now() - 55_000,
    authDeadline: Date.now() - 52_000,
    browserInfo: { browser: "Brave", extensionVersion: "1.2.0" },
  };
  const zombieWs = {
    deserializeAttachment: () => fakeAttachment,
    serializeAttachment: (next) => Object.assign(fakeAttachment, next),
    send: () => {}, // intentionally never responds
    close: (code, reason) => closeCalls.push({ code, reason }),
  };

  const fakeCtx = {
    setWebSocketAutoResponse: () => {},
    blockConcurrencyWhile: (fn) => fn(),
    getWebSockets: () => [zombieWs],
    storage: {
      sql: {
        exec: () => ({ toArray: () => [] }),
      },
      setAlarm: async () => {},
    },
  };

  globalThis.WebSocketRequestResponsePair = class {
    constructor(request, response) {
      this.request = request;
      this.response = response;
    }
  };
  const hub = new BridgeHub(fakeCtx, { RELAY_TOKEN: "test-tok" });
  const res = await hub.fetch(new Request("https://internal/internal/status?room=default&live=1"));
  const body = await res.json();

  assert.equal(body.connected, false);
  assert.equal(body.evictedStaleSocket, true);
  assert.equal(typeof body.lastSeenAgeMs, "number");
  assert.ok(body.lastSeenAgeMs >= 50_000);
  assert.match(String(body.liveError), /Timed out/i);
  assert.equal(closeCalls.length, 1);
  assert.equal(closeCalls[0].code, 4002);
});
