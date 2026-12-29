import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_DENYLIST,
  CHROME_PDF_VIEWER_PREFIX,
  matchPattern,
  findBlockingRule,
  isUrlBlocked,
} from "../extension/url-guard.js";

test("P0-8: blocks blob: wrapper URLs targeting denylisted hosts", () => {
  assert.equal(
    isUrlBlocked("blob:https://accounts.google.com/550e8400-e29b-41d4-a716-446655440000", DEFAULT_DENYLIST),
    true
  );
  assert.equal(
    findBlockingRule("blob:https://accounts.google.com/550e8400-e29b-41d4-a716-446655440000", DEFAULT_DENYLIST),
    "accounts.google.com"
  );
  assert.equal(isUrlBlocked("blob:null/123", ["ll/123"]), false);
});

test("P0-8: blocks view-source: and nested wrapper schemes", () => {
  assert.equal(
    isUrlBlocked("view-source:https://accounts.google.com/signin", DEFAULT_DENYLIST),
    true
  );
  assert.equal(
    isUrlBlocked("view-source:blob:https://myaccount.google.com/abc", DEFAULT_DENYLIST),
    true
  );
  assert.equal(
    isUrlBlocked("view-source:chrome://settings", DEFAULT_DENYLIST),
    true
  );
});

test("P0-8: blocks filesystem: wrapper URLs", () => {
  assert.equal(
    isUrlBlocked("filesystem:https://accounts.google.com/temporary/doc.pdf", DEFAULT_DENYLIST),
    true
  );
});

test("P0-8: normalizes trailing DNS dots", () => {
  assert.equal(isUrlBlocked("https://accounts.google.com./signin", DEFAULT_DENYLIST), true);
  assert.equal(isUrlBlocked("https://sub.accounts.google.com../", DEFAULT_DENYLIST), true);
  assert.equal(isUrlBlocked("https://accounts.google.com/", ["accounts.google.com."]), true);
});

test("P0-8: normalizes default ports and IPv6 literals", () => {
  assert.equal(isUrlBlocked("https://corp.local/secret", ["corp.local:443"]), true);
  assert.equal(isUrlBlocked("http://corp.local/secret", ["corp.local:443"]), false);
  assert.equal(isUrlBlocked("http://corp.local/secret", ["corp.local:80"]), true);
  assert.equal(isUrlBlocked("https://corp.local/secret", ["corp.local:80"]), false);
  assert.equal(isUrlBlocked("http://[::1]:8080/admin", ["[::1]:8080"]), true);
  assert.equal(isUrlBlocked("http://[::1]:8080/admin", ["::1"]), true);
  assert.equal(isUrlBlocked("http://[::1]:8080/admin", ["[::1]:9090"]), false);
});

test("P0-8: linear glob matcher is ReDoS-immune and WeakMap cache is fast", () => {
  const evilUrl = `https://example.com/${"a".repeat(50000)}!`;
  const t0 = performance.now();
  assert.equal(matchPattern(evilUrl, "*a*a*a*a*a*a*a*a*a*a*b"), false);
  const redosMs = performance.now() - t0;
  assert.ok(redosMs < 15, `expected ReDoS check < 15ms, got ${redosMs.toFixed(2)}ms`);

  const denylist = [
    ...DEFAULT_DENYLIST,
    "github.com/private-org",
    "https://corp.example/admin",
    "*.bank.*",
  ];
  // Prime cache
  findBlockingRule("https://en.wikipedia.org/wiki/Main_Page", denylist);
  const t1 = performance.now();
  for (let i = 0; i < 10000; i++) {
    assert.equal(findBlockingRule("https://en.wikipedia.org/wiki/Main_Page", denylist), null);
  }
  const cacheMs = performance.now() - t1;
  assert.ok(cacheMs < 200, `expected 10,000 cached checks < 200ms, got ${cacheMs.toFixed(2)}ms`);
});

test("P0-8: preserves all existing denylist rules and allowPdfViewer", () => {
  assert.equal(isUrlBlocked("chrome://extensions", DEFAULT_DENYLIST), true);
  assert.equal(isUrlBlocked("brave://settings", DEFAULT_DENYLIST), true);
  assert.equal(isUrlBlocked("file:///tmp/secret.pdf", DEFAULT_DENYLIST), true);
  assert.equal(isUrlBlocked("https://corp.com/admin/users", ["https://corp.com/admin"]), true);
  assert.equal(isUrlBlocked("http://corp.com/admin/users", ["https://corp.com/admin"]), false);
  assert.equal(isUrlBlocked("https://github.com/org/repo", ["github.com/org"]), true);
  assert.equal(isUrlBlocked("https://github.com/other/repo", ["github.com/org"]), false);
  assert.equal(isUrlBlocked("https://login.bank.com/auth", ["*.bank.*"]), true);
  assert.equal(isUrlBlocked(`${CHROME_PDF_VIEWER_PREFIX}index.html`, DEFAULT_DENYLIST), true);
  assert.equal(
    isUrlBlocked(`${CHROME_PDF_VIEWER_PREFIX}index.html`, DEFAULT_DENYLIST, { allowPdfViewer: true }),
    false
  );
  assert.equal(isUrlBlocked("https://en.wikipedia.org/wiki/Main_Page", DEFAULT_DENYLIST), false);
});
