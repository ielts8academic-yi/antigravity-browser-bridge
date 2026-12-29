import test from "node:test";
import assert from "node:assert/strict";
import { createMockChrome } from "./helpers/mock-chrome.mjs";

const mock = createMockChrome({ localStore: { enabled: false } });
globalThis.chrome = mock.chrome;
const { serializeSafeWsResponse } = await import("../extension/background.js");

const encoder = new TextEncoder();

test("P1-3: fast path passes 50 KB ASCII response unchanged", () => {
  const payload = { type: "res", id: "1", ok: true, data: { text: "a".repeat(50_000) } };
  const raw = serializeSafeWsResponse("eval_js", payload);
  assert.equal(raw, JSON.stringify(payload));
});

test("P1-3: multi-byte emoji over 1 MiB UTF-8 returns clean ok:false error under 900 KB", () => {
  const payload = { type: "res", id: "e1", ok: true, data: { value: "😀".repeat(300_000) } };
  const raw = serializeSafeWsResponse("eval_js", payload);
  const bytes = encoder.encode(raw).byteLength;
  assert.ok(bytes <= 900_000, `expected <= 900_000 bytes, got ${bytes}`);
  const parsed = JSON.parse(raw);
  assert.equal(parsed.ok, false);
  assert.match(parsed.error, /900 KB WebSocket limit/);
});

test("P1-3: oversized get_page_content trims text, sets flags, preserves interactive refs", () => {
  const interactive = Array.from({ length: 50 }, (_, i) => ({
    ref: `e${i + 1}`,
    tag: "button",
    label: `Btn ${i + 1}`,
  }));
  const payload = {
    type: "res",
    id: "c1",
    ok: true,
    data: {
      title: "Huge CJK Page",
      text: "漢".repeat(400_000), // 1.2 MB UTF-8
      interactive,
      links: [{ text: "Example", href: "https://example.com" }],
    },
  };
  const raw = serializeSafeWsResponse("get_page_content", payload);
  const bytes = encoder.encode(raw).byteLength;
  assert.ok(bytes <= 900_000, `expected <= 900_000 bytes, got ${bytes}`);
  const parsed = JSON.parse(raw);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.data.payloadTruncated, true);
  assert.equal(parsed.data.textTruncated, true);
  assert.equal(parsed.data.interactive.length, 50);
});

test("P1-3: oversized list_tabs truncates URLs and sets urlsTruncated:true", () => {
  const tabs = Array.from({ length: 400 }, (_, i) => ({
    id: i + 1,
    title: `T${i} `.repeat(40),
    url: `https://example.com/${i}?q=${"x".repeat(3000)}`,
  }));
  const payload = { type: "res", id: "l1", ok: true, data: { tabs, groups: [] } };
  const raw = serializeSafeWsResponse("list_tabs", payload);
  const bytes = encoder.encode(raw).byteLength;
  assert.ok(bytes <= 900_000, `expected <= 900_000 bytes, got ${bytes}`);
  const parsed = JSON.parse(raw);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.data.urlsTruncated, true);
  assert.ok(parsed.data.tabs[0].url.length <= 513);
});

test("P1-3: non-serializable BigInt and circular objects return clean error without throwing", () => {
  const big = serializeSafeWsResponse("eval_js", { type: "res", id: "b1", ok: true, data: { n: 123n } });
  assert.equal(JSON.parse(big).ok, false);
  assert.match(JSON.parse(big).error, /Failed to serialize/);

  const circular = {};
  circular.self = circular;
  const circ = serializeSafeWsResponse("eval_js", { type: "res", id: "b2", ok: true, data: circular });
  assert.equal(JSON.parse(circ).ok, false);
  assert.match(JSON.parse(circ).error, /Failed to serialize/);
});
