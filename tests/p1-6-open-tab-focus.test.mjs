import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createMockChrome } from "./helpers/mock-chrome.mjs";
import { parseFlags } from "../agent-kit/bridge-cli.mjs";

test("P1-6: open_tab honors all 6 combinations of followAgent x params.active", async () => {
  const cases = [
    { followAgent: false, active: undefined, expected: false },
    { followAgent: false, active: false, expected: false },
    { followAgent: false, active: true, expected: true },
    { followAgent: true, active: undefined, expected: true },
    { followAgent: true, active: false, expected: false },
    { followAgent: true, active: true, expected: true },
  ];

  const mock = createMockChrome({
    localStore: {
      enabled: true,
      relayUrl: "https://relay.example.com",
      token: "tok",
      followAgent: false,
      autoGroupTabs: false,
      showAgentCursor: false,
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
    send(d) { this.sent.push(JSON.parse(String(d))); }
    close() { this.readyState = 3; }
  };

  const sendRpc = (msg) =>
    new Promise((resolve) => {
      for (const fn of mock.listeners.get("runtime.onMessage") || []) fn(msg, {}, resolve);
    });

  await import(`../extension/background.js?p16=${Date.now()}`);
  await new Promise((r) => setTimeout(r, 30));

  try {
    for (let i = 0; i < cases.length; i++) {
      const c = cases[i];
      await sendRpc({ type: "save_settings", followAgent: c.followAgent });
      const params = { url: "https://example.com", waitForLoad: false };
      if (c.active !== undefined) params.active = c.active;
      for (const fn of socket.listeners.get("message") || []) {
        await fn({ data: JSON.stringify({ type: "cmd", id: `f${i}`, action: "open_tab", params }) });
      }
      const created = mock.calls.tabsCreate[mock.calls.tabsCreate.length - 1];
      assert.equal(
        created.active,
        c.expected,
        `followAgent=${c.followAgent}, params.active=${c.active} expected ${c.expected}`
      );
    }
  } finally {
    await sendRpc({ type: "disconnect" });
  }
});

test("P1-6: bridge-cli.mjs parseFlags handles --active, --background, omitted, and both CLI copies match byte-for-byte", () => {
  const plain = parseFlags(["https://example.com"]);
  assert.equal(plain.flags.active, undefined);
  assert.equal(plain.flags.background, undefined);

  const bg = parseFlags(["https://example.com", "--background"]);
  assert.equal(bg.flags.background, true);

  const act = parseFlags(["https://example.com", "--active"]);
  assert.equal(act.flags.active, true);

  const a = fs.readFileSync(path.resolve("agent-kit/bridge-cli.mjs"));
  const b = fs.readFileSync(path.resolve("agent-kit/my-browser-bridge/scripts/bridge-cli.mjs"));
  assert.equal(Buffer.compare(a, b), 0, "bridge-cli.mjs copies must be byte-identical");
});
