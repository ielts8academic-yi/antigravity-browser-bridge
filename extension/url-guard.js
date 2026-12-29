// Hardened, cached URL denylist matcher used by the Chrome/Brave extension (and unit tests).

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

const DEFAULT_PORTS = {
  "http:": "80",
  "https:": "443",
  "ws:": "80",
  "wss:": "443",
};

const WRAPPER_PREFIXES = ["blob:", "view-source:", "filesystem:"];

const compiledCache = new WeakMap();

function normalizeHost(host) {
  return String(host || "")
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/^\.+|\.+$/g, "");
}

function getEffectivePort(parsedUrl) {
  if (!parsedUrl) return "";
  return parsedUrl.port || DEFAULT_PORTS[parsedUrl.protocol] || "";
}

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
  const h = normalizeHost(urlHost);
  const p = normalizeHost(patHost);
  if (!h || !p) return false;
  return h === p || h.endsWith(`.${p}`);
}

/**
 * O(N) non-backtracking glob substring matcher (matches same strings as unanchored .* regex,
 * with guaranteed linear worst-case time — zero ReDoS).
 */
function globIncludes(haystack, segments) {
  let pos = 0;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (!seg) continue;
    const idx = haystack.indexOf(seg, pos);
    if (idx === -1) return false;
    pos = idx + seg.length;
  }
  return true;
}

function parseHostPort(rawHostPort) {
  const input = String(rawHostPort || "").trim();
  if (!input) return { host: "", port: "" };

  // Preserve explicit default ports (e.g., corp.local:80) that new URL("http://...") would strip.
  let explicitPort = "";
  if (input.startsWith("[")) {
    const bracketPortMatch = input.match(/\]:(\d+)$/);
    if (bracketPortMatch) explicitPort = bracketPortMatch[1];
  } else {
    const singleColonMatch = input.match(/^[^:]+:(\d+)$/);
    if (singleColonMatch) explicitPort = singleColonMatch[1];
  }

  // Handle unbracketed bare IPv6 literals such as "::1".
  const urlCandidate =
    !input.startsWith("[") && input.indexOf(":") !== input.lastIndexOf(":")
      ? `http://[${input}]`
      : `http://${input}`;

  try {
    const u = new URL(urlCandidate);
    return { host: normalizeHost(u.hostname), port: explicitPort || u.port || "" };
  } catch {
    if (explicitPort) {
      const hostPart = input.slice(0, input.length - explicitPort.length - 1);
      return { host: normalizeHost(hostPart), port: explicitPort };
    }
    return { host: normalizeHost(input), port: "" };
  }
}

export function compileRule(rawPattern) {
  const pattern = String(rawPattern || "").trim().toLowerCase();
  if (!pattern) return null;

  // 1. Scheme prefix rules like chrome://, brave://, file://, blob:, view-source:, filesystem:
  if (pattern.endsWith("://") || WRAPPER_PREFIXES.includes(pattern)) {
    return { raw: rawPattern, kind: "scheme", prefix: pattern };
  }

  // 2. Wildcard rules like *.bank.* or *internal*
  if (pattern.includes("*")) {
    const segments = pattern.replace(/\*+/g, "*").split("*").filter(Boolean);
    return { raw: rawPattern, kind: "wildcard", segments };
  }

  // 3. Full URL or scheme+host(+path) prefix like https://corp.com/admin
  if (pattern.includes("://")) {
    try {
      const parsedPat = new URL(pattern);
      return {
        raw: rawPattern,
        kind: "full_url",
        protocol: parsedPat.protocol,
        host: normalizeHost(parsedPat.hostname),
        port: parsedPat.port || "",
        pathname: parsedPat.pathname || "/",
      };
    } catch {
      return { raw: rawPattern, kind: "prefix", prefix: pattern };
    }
  }

  // 4. Host + path prefix without scheme like github.com/my-private-org
  if (pattern.includes("/")) {
    const slashIdx = pattern.indexOf("/");
    const { host, port } = parseHostPort(pattern.slice(0, slashIdx));
    const pathname = pattern.slice(slashIdx);
    return { raw: rawPattern, kind: "host_path", host, port, pathname };
  }

  // 5. Bare hostname (optionally with :port)
  const { host, port } = parseHostPort(pattern);
  return { raw: rawPattern, kind: "host", host, port };
}

function getCompiledDenylist(denylist) {
  if (!Array.isArray(denylist) || denylist.length === 0) return [];
  let cached = compiledCache.get(denylist);
  if (!cached) {
    cached = [];
    for (let i = 0; i < denylist.length; i++) {
      const compiled = compileRule(denylist[i]);
      if (compiled) cached.push(compiled);
    }
    compiledCache.set(denylist, cached);
  }
  return cached;
}

/**
 * Unwraps nested wrapper schemes (blob:, view-source:, filesystem:) so inner origins
 * are always checked against hostname and host/path rules.
 */
function parseUrlCandidates(rawUrl) {
  const candidates = [];
  const seen = new Set();
  let current = String(rawUrl || "").trim();

  for (let depth = 0; depth < 5 && current; depth++) {
    const lower = current.toLowerCase();
    if (seen.has(lower)) break;
    seen.add(lower);

    let parsed = null;
    try {
      parsed = new URL(lower);
    } catch {
      parsed = null;
    }

    // Avoid raw substring false-positives on unparseable unwrapped fragments (e.g. blob:null/123).
    if (depth > 0 && !parsed) break;

    candidates.push({
      lowerUrl: lower,
      parsedUrl: parsed,
      normHost: parsed ? normalizeHost(parsed.hostname) : "",
      effPort: parsed ? getEffectivePort(parsed) : "",
    });

    let unwrapped = "";
    for (let i = 0; i < WRAPPER_PREFIXES.length; i++) {
      const prefix = WRAPPER_PREFIXES[i];
      if (lower.startsWith(prefix)) {
        unwrapped = current.slice(prefix.length).trim();
        break;
      }
    }
    if (!unwrapped) break;
    current = unwrapped;
  }

  return candidates;
}

function matchCompiledRule(cand, rule) {
  switch (rule.kind) {
    case "scheme":
      return cand.lowerUrl.startsWith(rule.prefix);

    case "wildcard":
      return globIncludes(cand.lowerUrl, rule.segments);

    case "prefix":
      return cand.lowerUrl.startsWith(rule.prefix);

    case "full_url": {
      if (!cand.parsedUrl) return cand.lowerUrl.includes(rule.raw.toLowerCase());
      if (cand.parsedUrl.protocol !== rule.protocol) return false;
      if (rule.host && !hostMatches(cand.normHost, rule.host)) return false;
      if (rule.port && cand.effPort !== rule.port) return false;
      return pathMatchesPrefix(cand.parsedUrl.pathname, rule.pathname);
    }

    case "host_path": {
      if (!cand.parsedUrl) return cand.lowerUrl.includes(rule.raw.toLowerCase());
      if (!hostMatches(cand.normHost, rule.host)) return false;
      if (rule.port && cand.effPort !== rule.port) return false;
      return pathMatchesPrefix(cand.parsedUrl.pathname, rule.pathname);
    }

    case "host": {
      if (!cand.parsedUrl) return cand.lowerUrl.includes(rule.raw.toLowerCase());
      if (!hostMatches(cand.normHost, rule.host)) return false;
      if (rule.port && cand.effPort !== rule.port) return false;
      return true;
    }

    default:
      return false;
  }
}

export function matchPattern(url, rawPattern) {
  const rule = compileRule(rawPattern);
  if (!rule) return false;
  const candidates = parseUrlCandidates(url);
  for (let i = 0; i < candidates.length; i++) {
    if (matchCompiledRule(candidates[i], rule)) return true;
  }
  return false;
}

export function findBlockingRule(url, denylist, { allowPdfViewer = false } = {}) {
  if (!url) return null;
  if (allowPdfViewer && String(url).startsWith(CHROME_PDF_VIEWER_PREFIX)) {
    return null;
  }
  const rules = getCompiledDenylist(denylist);
  if (rules.length === 0) return null;

  const candidates = parseUrlCandidates(url);
  for (let r = 0; r < rules.length; r++) {
    const rule = rules[r];
    for (let c = 0; c < candidates.length; c++) {
      if (matchCompiledRule(candidates[c], rule)) {
        return rule.raw;
      }
    }
  }
  return null;
}

export function isUrlBlocked(url, denylist, options = {}) {
  return findBlockingRule(url, denylist, options) !== null;
}
