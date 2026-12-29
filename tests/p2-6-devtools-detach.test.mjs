import test from "node:test";
import assert from "node:assert/strict";
import { createMockChrome } from "./helpers/mock-chrome.mjs";

test("P2-6: cdp.detachAll skips user DevTools and other extensions' debugger targets", async () => {
  const mock = createMockChrome({
    sessionStore: { ag_attached_tabs: [] },
    debuggerTargets: [
      { tabId: 10, attached: true, extensionId: "my-ext-id" },
      { tabId: 20, attached: true, extensionId: undefined }, // user DevTools
      { tabId: 30, attached: true, extensionId: "other-ext-id" },
    ],
  });
  mock.chrome.runtime.id = "my-ext-id";
  globalThis.chrome = mock.chrome;

  const cdp = await import(`../extension/cdp.js?p2_6=${Date.now()}`);
  const detachedCount = await cdp.detachAll();

  assert.equal(detachedCount, 1);
  assert.deepEqual(mock.calls.debuggerDetach, [{ target: { tabId: 10 } }]);
});
