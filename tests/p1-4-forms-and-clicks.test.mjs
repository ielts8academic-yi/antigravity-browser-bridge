import test from "node:test";
import assert from "node:assert/strict";
import { loadPageHelpers } from "./helpers/load-page-helpers.mjs";
import { pageResolveTarget, pageFillForm } from "../extension/page-tools.js";

function makeEl({
  tagName = "BUTTON",
  type = undefined,
  textContent = "",
  value = "",
  rect = { left: 100, top: 200, width: 80, height: 32 },
  display = "block",
  checked = false,
  isContentEditable = false,
  onClick = null,
} = {}) {
  const events = [];
  let rectReads = 0;
  const el = {
    tagName,
    type,
    textContent,
    value,
    checked,
    isConnected: true,
    isContentEditable,
    hidden: false,
    disabled: false,
    style: { display, visibility: "visible" },
    getAttribute(name) {
      if (name === "type") return type ?? null;
      return null;
    },
    checkVisibility() {
      return display !== "none" && rect.width >= 1 && rect.height >= 1;
    },
    getBoundingClientRect() {
      rectReads++;
      return { ...rect };
    },
    scrollIntoView() {},
    focus() {},
    click() {
      if (onClick) onClick(el);
      else if (type === "checkbox" || type === "radio") {
        el.checked = !el.checked;
        el.dispatchEvent({ type: "input", bubbles: true });
        el.dispatchEvent({ type: "change", bubbles: true });
      }
    },
    dispatchEvent(ev) {
      events.push(ev);
    },
    _events: events,
    _getRectReads: () => rectReads,
  };
  return el;
}

test("P1-4: pageResolveTarget skips hidden --text match and rejects zero-sized selector", () => {
  const origDoc = globalThis.document;
  const origWin = globalThis.window;

  const hiddenBtn = makeEl({ textContent: "Submit", rect: { left: 0, top: 0, width: 0, height: 0 }, display: "none" });
  const visibleBtn = makeEl({ textContent: "Submit", rect: { left: 60, top: 184, width: 80, height: 32 } });

  globalThis.window = { __agRefs: new Map() };
  globalThis.document = {
    querySelector(sel) {
      if (sel === "#hidden-btn") return hiddenBtn;
      return null;
    },
    querySelectorAll(sel) {
      if (sel === "*") return [];
      return [hiddenBtn, visibleBtn];
    },
  };
  loadPageHelpers();

  try {
    const res = pageResolveTarget({ text: "Submit" });
    assert.equal(res.found, true);
    assert.equal(res.x, 100);
    assert.equal(res.y, 200);

    const zero = pageResolveTarget({ selector: "#hidden-btn" });
    assert.equal(zero.found, false);
    assert.match(zero.error, /hidden or zero-sized/);
  } finally {
    globalThis.document = origDoc;
    globalThis.window = origWin;
  }
});

test("P1-4: pageFillForm parses string booleans, fires change once on toggle and 0x when unchanged, isolates bad elements, reads rect once", () => {
  const origDoc = globalThis.document;
  const origWin = globalThis.window;

  const cb1 = makeEl({ tagName: "INPUT", type: "checkbox", checked: true });
  const cb2 = makeEl({ tagName: "INPUT", type: "checkbox", checked: false });
  const div = makeEl({ tagName: "DIV" });
  const inputs = Array.from({ length: 10 }, () => makeEl({ tagName: "INPUT", type: "text" }));

  const map = new Map([
    ["#cb1", cb1],
    ["#cb2", cb2],
    ["#bad-div", div],
  ]);
  inputs.forEach((el, i) => map.set(`#in${i}`, el));

  globalThis.window = { __agRefs: new Map() };
  globalThis.document = {
    querySelector: (sel) => map.get(sel) || null,
    querySelectorAll: () => [],
  };
  loadPageHelpers();

  try {
    const cbRes = pageFillForm([
      { selector: "#cb1", type: "checkbox", value: "false" },
      { selector: "#cb2", type: "checkbox", value: "0" },
    ]);
    assert.equal(cbRes[0].ok, true);
    assert.equal(cbRes[0].checked, false);
    assert.equal(cb1._events.filter((e) => e.type === "change").length, 1);

    assert.equal(cbRes[1].ok, true);
    assert.equal(cbRes[1].checked, false);
    assert.equal(cb2._events.filter((e) => e.type === "change").length, 0);

    const mixedRes = pageFillForm([
      { selector: "#in0", value: "first" },
      { selector: "#bad-div", value: "oops" },
      { selector: "#in1", value: "last" },
    ]);
    assert.equal(mixedRes[0].ok, true);
    assert.equal(mixedRes[1].ok, false);
    assert.match(mixedRes[1].error, /not a fillable/);
    assert.equal(mixedRes[2].ok, true);

    const ten = inputs.map((_, i) => ({ selector: `#in${i}`, value: `v${i}` }));
    const beforeReads = inputs.map((el) => el._getRectReads());
    pageFillForm(ten);
    const deltaReads = inputs.reduce((sum, el, i) => sum + (el._getRectReads() - beforeReads[i]), 0);
    assert.equal(deltaReads, 1, "getBoundingClientRect should only be called once at the end of batch");
  } finally {
    globalThis.document = origDoc;
    globalThis.window = origWin;
  }
});
