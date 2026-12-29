import test from "node:test";
import assert from "node:assert/strict";
import { createMockChrome } from "./helpers/mock-chrome.mjs";
import { resolveKeyDescriptor, captureScreenshot, evalInPage } from "../extension/cdp.js";

test("P1-8: resolveKeyDescriptor handles case-insensitive keys, F1-F12, Shift+a, Control+Enter, and literal +", () => {
  const enter = resolveKeyDescriptor("enter");
  assert.equal(enter.key, "Enter");
  assert.equal(enter.keyCode, 13);
  assert.equal(enter.text, "\r");

  const ctrlEnter = resolveKeyDescriptor("Control+Enter");
  assert.equal(ctrlEnter.key, "Enter");
  assert.equal(ctrlEnter.modifiers, 2);
  assert.equal(ctrlEnter.text, undefined);

  const f5 = resolveKeyDescriptor("F5");
  assert.equal(f5.key, "F5");
  assert.equal(f5.keyCode, 116);

  const f12 = resolveKeyDescriptor("f12");
  assert.equal(f12.key, "F12");
  assert.equal(f12.keyCode, 123);

  const shiftA = resolveKeyDescriptor("Shift+a");
  assert.equal(shiftA.key, "A");
  assert.equal(shiftA.code, "KeyA");
  assert.equal(shiftA.modifiers, 8);
  assert.equal(shiftA.text, "A");
  assert.equal(shiftA.unmodifiedText, "a");

  const plus = resolveKeyDescriptor("+");
  assert.equal(plus.key, "+");
  assert.equal(plus.text, "+");

  const ctrlPlus = resolveKeyDescriptor("Control++");
  assert.equal(ctrlPlus.key, "+");
  assert.equal(ctrlPlus.modifiers, 2);
  assert.equal(ctrlPlus.text, undefined);
});

test("P1-8: captureScreenshot prefers cssContentSize over deprecated contentSize for HiDPI", async () => {
  const mock = createMockChrome();
  let capturedClip = null;
  mock.chrome.debugger.sendCommand = async (_target, method, params) => {
    if (method === "Page.getLayoutMetrics") {
      return {
        cssContentSize: { width: 1200, height: 3000 },
        contentSize: { width: 2400, height: 6000 },
      };
    }
    if (method === "Page.captureScreenshot") {
      capturedClip = params.clip;
      return { data: "abc" };
    }
    return {};
  };
  globalThis.chrome = mock.chrome;

  await captureScreenshot(1, { fullPage: true });
  assert.equal(capturedClip.width, 1200);
  assert.equal(capturedClip.height, 3000);
});

test("P1-8: evalInPage handles expressions with return, trailing semicolon, block statements, and never retries ReferenceError", async () => {
  const mock = createMockChrome();
  const seenExpressions = [];
  mock.chrome.debugger.sendCommand = async (_target, method, params) => {
    if (method === "Runtime.evaluate") {
      seenExpressions.push(params.expression);
      if (params.expression.includes("boomRef")) {
        return {
          exceptionDetails: {
            exception: { className: "ReferenceError", description: "ReferenceError: boomRef is not defined" },
          },
        };
      }
      if (params.expression.includes("map(x => { return x * 2; })")) {
        return { result: { value: [2, 4, 6] } };
      }
      if (params.expression.includes("document.title") && !params.expression.includes("document.title;")) {
        return { result: { value: "Example" } };
      }
      if (params.expression.includes("const a = 2; return a + 3;")) {
        return { result: { value: 5 } };
      }
    }
    return {};
  };
  globalThis.chrome = mock.chrome;

  seenExpressions.length = 0;
  const arr = await evalInPage(1, "[1, 2, 3].map(x => { return x * 2; })");
  assert.deepEqual(arr, [2, 4, 6]);
  assert.equal(seenExpressions.length, 1);
  assert.ok(seenExpressions[0].startsWith("(async () => ("), "expression must use exprWrapped");

  seenExpressions.length = 0;
  const title = await evalInPage(1, "document.title;");
  assert.equal(title, "Example");
  assert.equal(seenExpressions.length, 1);

  seenExpressions.length = 0;
  const sum = await evalInPage(1, "const a = 2; return a + 3;");
  assert.equal(sum, 5);
  assert.equal(seenExpressions.length, 1);
  assert.ok(seenExpressions[0].startsWith("(async () => {"), "block statement must use bodyWrapped");

  seenExpressions.length = 0;
  await assert.rejects(() => evalInPage(1, "boomRef"), /ReferenceError/);
  assert.equal(seenExpressions.length, 1, "runtime ReferenceError must never be retried");
});
