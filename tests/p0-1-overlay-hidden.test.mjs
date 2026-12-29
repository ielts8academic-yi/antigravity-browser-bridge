import test from "node:test";
import assert from "node:assert/strict";
import { overlaySetHidden } from "../extension/agent-overlay.js";

function setupMockDom({ hidden, visibilityState, rafImpl }) {
  const removed = [];
  const props = new Map();
  let offsetReads = 0;

  const host = {
    style: {
      setProperty(k, v, p) {
        props.set(k, { v, p });
      },
      removeProperty(k) {
        removed.push(k);
        props.delete(k);
      },
    },
    get offsetHeight() {
      offsetReads++;
      return 100;
    },
  };

  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevRaf = globalThis.requestAnimationFrame;

  globalThis.window = {};
  globalThis.document = {
    hidden,
    visibilityState,
    getElementById(id) {
      return id === "__ag_agent_overlay_host__" ? host : null;
    },
  };
  globalThis.requestAnimationFrame = rafImpl;

  return {
    props,
    removed,
    getOffsetReads: () => offsetReads,
    restore() {
      globalThis.document = prevDoc;
      globalThis.window = prevWin;
      globalThis.requestAnimationFrame = prevRaf;
    },
  };
}

test("P0-1: hidden tab fast path resolves in < 20ms even when rAF never fires", async () => {
  const env = setupMockDom({
    hidden: true,
    visibilityState: "hidden",
    rafImpl: () => 1, // never calls callback
  });
  try {
    const start = performance.now();
    const res = await overlaySetHidden(true);
    const elapsed = performance.now() - start;

    assert.equal(res.ok, true);
    assert.equal(res.existed, true);
    assert.equal(res.hidden, true);
    assert.equal(res.fastPath, "hidden_tab");
    assert.ok(elapsed < 20, `expected < 20ms, got ${elapsed.toFixed(1)}ms`);
    assert.deepEqual(env.props.get("display"), { v: "none", p: "important" });
    assert.deepEqual(env.props.get("visibility"), { v: "hidden", p: "important" });
    assert.equal(env.getOffsetReads(), 1);
  } finally {
    env.restore();
  }
});

test("P0-1: occluded visible tab falls back within ~80-150ms when rAF never fires", async () => {
  const env = setupMockDom({
    hidden: false,
    visibilityState: "visible",
    rafImpl: () => 1, // never calls callback
  });
  try {
    const start = performance.now();
    const res = await overlaySetHidden(true);
    const elapsed = performance.now() - start;

    assert.equal(res.ok, true);
    assert.equal(res.existed, true);
    assert.equal(res.hidden, true);
    assert.equal(res.fastPath, "raf_bounded");
    assert.ok(elapsed >= 70 && elapsed < 250, `expected ~80-150ms, got ${elapsed.toFixed(1)}ms`);
  } finally {
    env.restore();
  }
});

test("P0-1: visible tab hides after 2 animation frames and restores cleanly", async () => {
  let frames = 0;
  const env = setupMockDom({
    hidden: false,
    visibilityState: "visible",
    rafImpl: (cb) => {
      frames++;
      return setTimeout(cb, 5);
    },
  });
  try {
    const hideRes = await overlaySetHidden(true);
    assert.equal(hideRes.ok, true);
    assert.equal(hideRes.existed, true);
    assert.equal(hideRes.hidden, true);
    assert.equal(hideRes.fastPath, "raf_bounded");
    assert.equal(frames, 2);
    assert.deepEqual(env.props.get("display"), { v: "none", p: "important" });
    assert.deepEqual(env.props.get("visibility"), { v: "hidden", p: "important" });

    const showRes = await overlaySetHidden(false);
    assert.equal(showRes.ok, true);
    assert.equal(showRes.existed, true);
    assert.equal(showRes.hidden, false);
    assert.equal(env.props.has("display"), false);
    assert.equal(env.props.has("visibility"), false);
  } finally {
    env.restore();
  }
});
