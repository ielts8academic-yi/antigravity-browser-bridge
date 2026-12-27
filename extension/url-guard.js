// Shared URL denylist matcher used by the Chrome/Brave extension (and unit tests).

export const DEFAULT_DENYLIST = [
  "accounts.google.com",
  "myaccount.google.com",
  "chrome://",
  "brave://",
  "chrome-extension://",
  "edge://",
  "file://",
];

export const CHROME_PDF_VIEWER_PREFIX =
  "chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/";

function pathMatchesPrefix(urlPath, patPath) {
  const normUrl = (urlPath || "/").toLowerCase();
  const normPat = (patPath || "/").toLowerCase();
  if (normPat === "/" || normPat === "") return true;
  if (normPat.endsWith("/")) {
    return normUrl.startsWith(normPat) || normUrl === normPat.slice(0, -1);
  }
  return normUrl === normPat || normUrl.startsWith(`${normPat}/`);
}

function hostMatches(urlHost, patHost) {
  const h = String(urlHost || "").toLowerCase();
  const p = String(patHost || "").toLowerCase().replace(/^\.+/, "");
  if (!p) return false;
  return h === p || h.endsWith(`.${p}`);
}

export function matchPattern(url, rawPattern) {
  const pattern = String(rawPattern || "").trim().toLowerCase();
  if (!pattern) return false;
  const lowerUrl = String(url || "").trim().toLowerCase();
  if (!lowerUrl) return false;

  // 1. Scheme prefix rules like chrome://, brave://, chrome-extension://, file://
  if (pattern.endsWith("://")) {
    return lowerUrl.startsWith(pattern);
  }

  // 2. Wildcard rules like *.bank.* or *internal* (collapse repeated * to prevent ReDoS)
  if (pattern.includes("*")) {
    const collapsed = pattern.replace(/\*+/g, "*");
    const escaped = collapsed.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
    return new RegExp(escaped).test(lowerUrl);
  }

  let parsedUrl = null;
  try {
    parsedUrl = new URL(lowerUrl);
  } catch {
    return lowerUrl.includes(pattern);
  }

  // 3. Full URL or scheme+host(+path) prefix like https://mail.google.com or https://corp.com/admin
  if (pattern.includes("://")) {
    try {
      const parsedPat = new URL(pattern);
      if (parsedUrl.protocol !== parsedPat.protocol) return false;
      if (parsedPat.hostname && !hostMatches(parsedUrl.hostname, parsedPat.hostname)) {
        return false;
      }
      if (parsedPat.port && parsedUrl.port !== parsedPat.port) return false;
      return pathMatchesPrefix(parsedUrl.pathname, parsedPat.pathname);
    } catch {
      return lowerUrl.startsWith(pattern);
    }
  }

  // 4. Host + path prefix without scheme like github.com/my-private-org or corp.local/hr
  if (pattern.includes("/")) {
    const slashIdx = pattern.indexOf("/");
    const patHostPort = pattern.slice(0, slashIdx);
    const patPath = pattern.slice(slashIdx);
    const [patHost, patPort] = patHostPort.split(":");
    if (!hostMatches(parsedUrl.hostname, patHost)) return false;
    if (patPort && parsedUrl.port !== patPort) return false;
    return pathMatchesPrefix(parsedUrl.pathname, patPath);
  }

  // 5. Bare hostname (optionally with :port) — exact host or subdomain match
  const [patHost, patPort] = pattern.split(":");
  if (!hostMatches(parsedUrl.hostname, patHost)) return false;
  if (patPort && parsedUrl.port !== patPort) return false;
  return true;
}

export function findBlockingRule(url, denylist, { allowPdfViewer = false } = {}) {
  if (!url) return null;
  if (allowPdfViewer && String(url).startsWith(CHROME_PDF_VIEWER_PREFIX)) {
    return null;
  }
  for (const pat of denylist || []) {
    if (matchPattern(url, pat)) {
      return pat;
    }
  }
  return null;
}

export function isUrlBlocked(url, denylist, options = {}) {
  return findBlockingRule(url, denylist, options) !== null;
}
