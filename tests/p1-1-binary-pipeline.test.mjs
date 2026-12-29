import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { pageOpenBlobPdf, pageReadBlobChunk, pageCloseBlob } from "../extension/page-tools.js";
import { createMockChrome } from "./helpers/mock-chrome.mjs";

const require = createRequire(import.meta.url);

function loadHubClass() {
  const ts = require("../relay/node_modules/typescript");
  const src = fs.readFileSync(path.resolve("relay/src/hub.ts"), "utf8");
  const out = ts.transpileModule(src, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;

  const mod = { exports: {} };
  const fakeRequire = (id) => {
    if (id === "cloudflare:workers") {
      return {
        DurableObject: class {
          constructor(ctx, env) {
            this.ctx = ctx;
            this.env = env;
          }
        },
      };
    }
    throw new Error(`Unexpected import: ${id}`);
  };
  globalThis.WebSocketRequestResponsePair = class {
    constructor(req, res) {
      this.request = req;
      this.response = res;
    }
  };
  new Function("require", "module", "exports", out)(fakeRequire, mod, mod.exports);
  return mod.exports.BridgeHub;
}

test("P1-1: pageOpenBlobPdf rejects non-PDF 20MB blob after reading only bytes 0..4", async () => {
  const origFetch = globalThis.fetch;
  const origWindow = globalThis.window;
  let maxSliceEnd = 0;
  let fullArrayBufferCalled = false;

  const fakeBlob = {
    size: 20 * 1024 * 1024,
    type: "text/html",
    slice(start, end) {
      maxSliceEnd = Math.max(maxSliceEnd, end);
      const bytes = new TextEncoder().encode("<html><body>hi</body></html>").slice(start, end);
      return {
        size: bytes.byteLength,
        async arrayBuffer() {
          return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        },
      };
    },
    async arrayBuffer() {
      fullArrayBufferCalled = true;
      throw new Error("Must never read full arrayBuffer of non-PDF blob!");
    },
  };

  globalThis.window = {};
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    headers: new Headers({ "content-type": "text/html", "content-length": String(fakeBlob.size) }),
    async blob() {
      return fakeBlob;
    },
  });

  try {
    const res = await pageOpenBlobPdf("blob:https://example.com/fake-html", 25 * 1024 * 1024);
    assert.equal(res.ok, false);
    assert.match(res.error, /missing %PDF header/);
    assert.equal(maxSliceEnd, 4);
    assert.equal(fullArrayBufferCalled, false);
  } finally {
    globalThis.fetch = origFetch;
    globalThis.window = origWindow;
  }
});

test("P1-1: chunked blob PDF open/read/close round-trips 1.3 MB valid PDF and cleans up handle", async () => {
  const origFetch = globalThis.fetch;
  const origWindow = globalThis.window;
  const size = 1300 * 1024;
  const raw = new Uint8Array(size);
  raw[0] = 0x25; // %
  raw[1] = 0x50; // P
  raw[2] = 0x44; // D
  raw[3] = 0x46; // F
  for (let i = 4; i < size; i++) raw[i] = i % 251;

  const pdfBlob = new Blob([raw], { type: "application/pdf" });
  globalThis.window = {};
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    headers: new Headers({ "content-type": "application/pdf", "content-length": String(size) }),
    async blob() {
      return pdfBlob;
    },
  });

  try {
    const opened = await pageOpenBlobPdf("blob:https://example.com/doc", 25 * 1024 * 1024);
    assert.equal(opened.ok, true);
    assert.equal(opened.sizeBytes, size);

    const chunkSize = 512 * 1024;
    const rebuilt = new Uint8Array(size);
    let chunks = 0;
    for (let off = 0; off < size; off += chunkSize) {
      const len = Math.min(chunkSize, size - off);
      const r = await pageReadBlobChunk(opened.handleId, off, len);
      assert.equal(r.ok, true);
      const buf = Buffer.from(r.base64, "base64");
      rebuilt.set(buf, off);
      chunks++;
    }
    assert.equal(chunks, 3);
    assert.deepEqual(rebuilt, raw);

    const closed = pageCloseBlob(opened.handleId);
    assert.equal(closed.ok, true);
    assert.equal(globalThis.window.__agBlobHandles.size, 0);
  } finally {
    globalThis.fetch = origFetch;
    globalThis.window = origWindow;
  }
});

test("P1-1: hub.ts handleBlobChunk uses O(1) incremental accounting, idempotent retries, and single setAlarm", async () => {
  const BridgeHub = loadHubClass();
  const blobs = new Map();
  const chunks = new Map();
  const queries = [];
  let alarmCalls = 0;

  const sql = {
    exec(query, ...args) {
      queries.push(query);
      const q = query.replace(/\s+/g, " ").trim();
      if (q.startsWith("CREATE TABLE") || q.startsWith("ALTER TABLE")) {
        return { toArray: () => [] };
      }
      if (q.startsWith("DELETE FROM blob_chunks WHERE blob_id IN")) {
        return { toArray: () => [] };
      }
      if (q.startsWith("DELETE FROM blobs WHERE expires_at")) {
        return { toArray: () => [] };
      }
      if (q.startsWith("SELECT id, total_bytes, total_chunks, received_chunks FROM blobs WHERE id = ?")) {
        const row = blobs.get(args[0]);
        return { toArray: () => (row ? [{ ...row }] : []) };
      }
      if (q.startsWith("INSERT INTO blobs")) {
        const [id, mime_type, filename, total_chunks, created_at, expires_at] = args;
        blobs.set(id, { id, mime_type, filename, total_chunks, total_bytes: 0, received_chunks: 0, created_at, expires_at });
        return { toArray: () => [] };
      }
      if (q.startsWith("SELECT length(data) AS sz FROM blob_chunks WHERE blob_id = ? AND chunk_index = ?")) {
        const data = chunks.get(`${args[0]}:${args[1]}`);
        return { toArray: () => (data ? [{ sz: data.byteLength }] : []) };
      }
      if (q.startsWith("INSERT OR REPLACE INTO blob_chunks")) {
        chunks.set(`${args[0]}:${args[1]}`, args[2]);
        return { toArray: () => [] };
      }
      if (q.startsWith("UPDATE blobs SET total_bytes = ?, received_chunks = ?, expires_at = ? WHERE id = ?")) {
        const row = blobs.get(args[3]);
        row.total_bytes = args[0];
        row.received_chunks = args[1];
        row.expires_at = args[2];
        return { toArray: () => [] };
      }
      if (q.startsWith("SELECT MIN(expires_at) AS next_exp FROM blobs")) {
        let min = null;
        for (const b of blobs.values()) {
          if (min === null || b.expires_at < min) min = b.expires_at;
        }
        return { toArray: () => [{ next_exp: min }] };
      }
      throw new Error(`Unhandled SQL: ${q}`);
    },
  };

  const ctx = {
    storage: {
      sql,
      async setAlarm() {
        alarmCalls++;
      },
    },
    setWebSocketAutoResponse() {},
    blockConcurrencyWhile(fn) {
      return fn();
    },
    getWebSockets() {
      return [];
    },
  };

  const hub = new BridgeHub(ctx, { RELAY_TOKEN: "tok" });
  const blobId = "blobtest1234";
  const upload = async (idx, byteVal, len = 100) => {
    const data = new Uint8Array(len).fill(byteVal);
    const res = await hub.fetch(
      new Request(`https://hub/internal/blob/${blobId}/chunk`, {
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          "X-Chunk-Index": String(idx),
          "X-Chunk-Total": "10",
          "X-Blob-Mime": "application/pdf",
          "X-Blob-Filename": "sample.pdf",
        },
        body: data,
      })
    );
    assert.equal(res.status, 200);
    return res.json();
  };

  for (let i = 0; i < 10; i++) {
    await upload(i, i, 100 + i);
  }
  // Retry chunk 3 with same size (idempotent)
  const retryRes = await upload(3, 99, 103);
  const expectedTotal = Array.from({ length: 10 }, (_, i) => 100 + i).reduce((a, b) => a + b, 0);

  assert.equal(retryRes.receivedChunks, 10);
  assert.equal(retryRes.totalBytes, expectedTotal);
  assert.equal(retryRes.complete, true);
  assert.equal(alarmCalls, 1, "setAlarm should only be called once for chunk 0");
  assert.equal(
    queries.some((q) => q.includes("SUM(length(data))")),
    false,
    "O(N^2) SUM(length(data)) scan must be gone"
  );
});

test("P1-1: INLINE_SCREENSHOT_LIMIT keeps 550 KB inline and chunks 800 KB", async () => {
  const uploads = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    uploads.push({ url: String(url), method: init?.method || "GET" });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };

  const mock = createMockChrome({
    localStore: {
      enabled: true,
      relayUrl: "https://relay.example.com",
      token: "tok",
      hideOverlayInScreenshots: false,
    },
    tabs: [{ id: 10, windowId: 1, active: false, url: "https://example.com", title: "Ex", status: "complete" }],
  });
  let shotSize = 550_000;
  mock.chrome.debugger.sendCommand = async (_target, method) => {
    if (method === "Page.captureScreenshot") {
      return { data: "A".repeat(shotSize) };
    }
    return {};
  };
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

  await import(`../extension/background.js?p11=${Date.now()}`);
  await new Promise((r) => setTimeout(r, 30));

  try {
    const runShot = async (id) => {
      for (const fn of socket.listeners.get("message") || []) {
        await fn({ data: JSON.stringify({ type: "cmd", id, action: "screenshot", params: { tabId: 10 } }) });
      }
      return socket.sent.find((m) => m.type === "res" && m.id === id);
    };

    const res550 = await runShot("s550");
    assert.equal(res550.ok, true);
    assert.equal(res550.data.data.length, 550_000);
    assert.equal(uploads.length, 0);

    shotSize = 800_000;
    const res800 = await runShot("s800");
    assert.equal(res800.ok, true);
    assert.equal(typeof res800.data.blobId, "string");
    assert.ok(uploads.length >= 1, "800 KB screenshot must upload in chunks");
  } finally {
    await sendRpc({ type: "disconnect" });
    globalThis.fetch = origFetch;
  }
});
