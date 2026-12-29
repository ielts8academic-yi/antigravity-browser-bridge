import test from "node:test";
import assert from "node:assert/strict";
import * as overlay from "../extension/agent-overlay.js";
import * as pageTools from "../extension/page-tools.js";

const INJECTED_EXPORTS = [
  ["agent-overlay.js", "overlayShowAction", overlay.overlayShowAction],
  ["agent-overlay.js", "overlayDispatch", overlay.overlayDispatch],
  ["agent-overlay.js", "overlaySetHidden", overlay.overlaySetHidden],
  ["agent-overlay.js", "overlayClear", overlay.overlayClear],
  ["page-tools.js", "pageSnapshot", pageTools.pageSnapshot],
  ["page-tools.js", "pageResolveTarget", pageTools.pageResolveTarget],
  ["page-tools.js", "pageSelectOption", pageTools.pageSelectOption],
  ["page-tools.js", "pageFillForm", pageTools.pageFillForm],
  ["page-tools.js", "pageScroll", pageTools.pageScroll],
  ["page-tools.js", "pageFindPdfEmbeds", pageTools.pageFindPdfEmbeds],
  ["page-tools.js", "pageWaitForCondition", pageTools.pageWaitForCondition],
  ["page-tools.js", "pageCheckWait", pageTools.pageCheckWait],
  ["page-tools.js", "pageOpenBlobPdf", pageTools.pageOpenBlobPdf],
  ["page-tools.js", "pageReadBlobChunk", pageTools.pageReadBlobChunk],
  ["page-tools.js", "pageCloseBlob", pageTools.pageCloseBlob],
  ["page-tools.js", "pageFetchBlobUrl", pageTools.pageFetchBlobUrl],
];

for (const [file, name, fn] of INJECTED_EXPORTS) {
  test(`${file}:${name} compiles standalone via new Function()`, () => {
    assert.equal(typeof fn, "function");
    const reconstructed = new Function(`return (${fn.toString()});`)();
    assert.equal(typeof reconstructed, "function");
  });
}

test("agent-overlay.js overlayDispatch payload stays tiny (< 350 bytes)", () => {
  assert.ok(
    overlay.overlayDispatch.toString().length < 350,
    `overlayDispatch grew too large: ${overlay.overlayDispatch.toString().length} bytes`
  );
});

test("agent-overlay.js CSS avoids box-shadow keyframe animation & backdrop-filter and honors --ag-accent", () => {
  const src = overlay.overlayShowAction.toString();
  assert.ok(!src.includes("backdrop-filter"), "backdrop-filter should be removed for compositor perf");
  const pulseIdx = src.indexOf("@keyframes agPulse");
  assert.ok(pulseIdx !== -1, "@keyframes agPulse must exist");
  const pulseBlock = src.slice(pulseIdx, pulseIdx + 300);
  assert.ok(!pulseBlock.includes("box-shadow"), "agPulse must animate transform/opacity, not box-shadow");
  assert.ok(pulseBlock.includes("transform") && pulseBlock.includes("opacity"));
  assert.ok(src.includes('fill="var(--ag-accent, #3B82F6)"'), "SVG cursor fill must use --ag-accent");
  assert.ok(!src.includes("transition: left"), "focusBox must not transition layout left/top/width/height");
});
