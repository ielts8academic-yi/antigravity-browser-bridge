#!/usr/bin/env node
// Zero-dependency CLI client for Antigravity Browser Bridge (works in ANY Antigravity account).
// Reads BRIDGE_URL (required), BRIDGE_ROOM (optional, default "default"), and BRIDGE_TOKEN (optional if proxy-injected via Network Secrets).

import { realpathSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const BOOLEAN_FLAGS = new Set([
  "no-wait",
  "active",
  "background",
  "full-page",
  "clear",
  "enter",
  "no-live",
  "no-out",
  "no-group",
  "collapsed",
  "expanded",
  "all",
  "help",
]);

function parseTabIdList(raw) {
  if (!raw) return undefined;
  const ids = String(raw)
    .split(",")
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isInteger(n));
  return ids.length > 0 ? ids : undefined;
}

function getEnvConfig() {
  return {
    bridgeUrl: (process.env.BRIDGE_URL || "").trim().replace(/\/+$/, ""),
    bridgeToken: (process.env.BRIDGE_TOKEN || "").trim(),
    bridgeRoom: (process.env.BRIDGE_ROOM || "default").trim() || "default",
  };
}

function authHeaders(bridgeToken, extra = {}) {
  const h = { ...extra };
  if (bridgeToken) {
    h["Authorization"] = `Bearer ${bridgeToken}`;
  }
  return h;
}

function buildQuery(bridgeRoom, extra = {}) {
  const params = new URLSearchParams();
  if (bridgeRoom && bridgeRoom !== "default") {
    params.set("room", bridgeRoom);
  }
  for (const [k, v] of Object.entries(extra)) {
    if (v !== undefined && v !== null && v !== "") {
      params.set(k, String(v));
    }
  }
  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

export function parseFlags(argv) {
  const positional = [];
  const flags = {};
  let endOfFlags = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (endOfFlags) {
      positional.push(arg);
      continue;
    }
    if (arg === "--") {
      endOfFlags = true;
      continue;
    }
    if (arg.startsWith("--") && arg.length > 2) {
      const body = arg.slice(2);
      const eqIdx = body.indexOf("=");
      if (eqIdx !== -1) {
        const key = body.slice(0, eqIdx);
        const val = body.slice(eqIdx + 1);
        if (BOOLEAN_FLAGS.has(key)) {
          flags[key] = val !== "false" && val !== "0";
        } else {
          flags[key] = val;
        }
        continue;
      }

      const key = body;
      if (BOOLEAN_FLAGS.has(key)) {
        flags[key] = true;
        continue;
      }

      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(arg);
    }
  }

  return { positional, flags };
}

async function apiGetStatus(cfg, { live = true } = {}) {
  const qs = buildQuery(cfg.bridgeRoom, live ? { live: "1" } : {});
  const res = await fetch(`${cfg.bridgeUrl}/api/status${qs}`, {
    headers: authHeaders(cfg.bridgeToken),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text}`);
  return JSON.parse(text);
}

async function apiCommand(cfg, action, params = {}, timeoutMs = 45000) {
  const qs = buildQuery(cfg.bridgeRoom);
  const res = await fetch(`${cfg.bridgeUrl}/api/command${qs}`, {
    method: "POST",
    headers: authHeaders(cfg.bridgeToken, { "Content-Type": "application/json" }),
    body: JSON.stringify({ action, params, timeoutMs }),
  });
  const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `Command failed (HTTP ${res.status})`);
  }
  return data.data;
}

async function downloadBlob(cfg, blobId, outPath) {
  const qs = buildQuery(cfg.bridgeRoom);
  const url = `${cfg.bridgeUrl}/api/blob/${encodeURIComponent(blobId)}${qs}`;
  const res = await fetch(url, {
    headers: authHeaders(cfg.bridgeToken),
  });
  if (!res.ok) {
    throw new Error(`Failed to download blob ${blobId}: HTTP ${res.status}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  const fullOut = resolve(outPath);
  writeFileSync(fullOut, buf);

  // Await immediate cleanup on relay (short timeout so we never hang on exit)
  try {
    await fetch(url, {
      method: "DELETE",
      headers: authHeaders(cfg.bridgeToken),
      signal: AbortSignal.timeout(4000),
    });
  } catch {
    // Best-effort; DO alarm purges after 30 min if delete fails
  }

  return { savedTo: fullOut, sizeBytes: buf.byteLength };
}

function printHelp() {
  console.log(`Antigravity Browser Bridge CLI (v1.3.0)

Env vars:
  BRIDGE_URL     Relay URL (required), e.g. https://antigravity-browser-bridge.you.workers.dev
  BRIDGE_TOKEN   Secret token (optional if injected via Antigravity Network Secrets)
  BRIDGE_ROOM    Room name (default: "default")

Commands:
  status [--no-live]
  tabs
  open <url> [--no-wait] [--active | --background] [--no-group] [--group-title NAME] [--group-color COLOR]
  navigate <url> [--tab ID] [--no-wait] [--no-group] [--group-title NAME] [--group-color COLOR]
  group [--tabs ID1,ID2 | --tab ID] [--group-id ID] [--title NAME] [--color COLOR] [--collapsed | --expanded]
  ungroup [--tabs ID1,ID2 | --tab ID] [--all]
  activate <tabId>
  close <tabId>
  content [--tab ID] [--max-chars N]
  screenshot [--tab ID] [--full-page] [--format jpeg|png] [--quality 75] [--out shot.jpg]
  click [--tab ID] [--ref e5 | --selector CSS | --text "Submit" | --x N --y N] [--button left] [--count 1]
  type <text> [--tab ID] [--ref e3 | --selector CSS] [--clear] [--enter]
  press <key> [--tab ID]
  select <value> [--tab ID] [--ref e4 | --selector CSS]
  scroll [--tab ID] [--direction down|up|top|bottom] [--amount 600] [--ref e9 | --selector CSS]
  fill-form --json '<fieldsJson>' [--tab ID] [--submit-ref e10 | --submit-selector CSS]
  wait [--tab ID] [--selector CSS] [--text TEXT] [--url-includes STR] [--timeout 15000]
  pdf [--tab ID] [--url URL] [--out document.pdf | --no-out]
  eval <code> [--tab ID]
  clear-overlay [--tab ID]
  detach [--tab ID]
  raw <action> '<paramsJson>'
`);
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === "help" || cmd === "--help" || cmd === "-h") {
    printHelp();
    return;
  }

  const cfg = getEnvConfig();
  if (!cfg.bridgeUrl) {
    console.error("Error: Set BRIDGE_URL environment variable (e.g. https://your-bridge.workers.dev)");
    process.exit(1);
  }

  const { positional, flags } = parseFlags(rest);
  if (flags.help) {
    printHelp();
    return;
  }

  const tabId = flags.tab !== undefined ? Number(flags.tab) : undefined;
  const groupParams = {
    ...(flags["no-group"] ? { group: false } : {}),
    ...(flags["group-title"] ? { groupTitle: String(flags["group-title"]) } : {}),
    ...(flags["group-color"] ? { groupColor: String(flags["group-color"]) } : {}),
  };

  let result;
  switch (cmd) {
    case "status":
      result = await apiGetStatus(cfg, { live: !flags["no-live"] });
      break;
    case "tabs":
      result = await apiCommand(cfg, "list_tabs");
      break;
    case "open":
      result = await apiCommand(cfg, "open_tab", {
        url: positional[0],
        ...(flags.background ? { active: false } : flags.active ? { active: true } : {}),
        waitForLoad: !flags["no-wait"],
        ...groupParams,
      });
      break;
    case "navigate":
      result = await apiCommand(cfg, "navigate", {
        url: positional[0],
        tabId,
        waitForLoad: !flags["no-wait"],
        ...groupParams,
      });
      break;
    case "group":
      result = await apiCommand(cfg, "group_tabs", {
        tabIds: parseTabIdList(flags.tabs),
        tabId,
        groupId: flags["group-id"] !== undefined ? Number(flags["group-id"]) : undefined,
        title: flags.title ? String(flags.title) : flags["group-title"] ? String(flags["group-title"]) : undefined,
        color: flags.color ? String(flags.color) : flags["group-color"] ? String(flags["group-color"]) : undefined,
        collapsed: flags.collapsed ? true : flags.expanded ? false : undefined,
      });
      break;
    case "ungroup":
      result = await apiCommand(cfg, "ungroup_tabs", {
        tabIds: parseTabIdList(flags.tabs),
        tabId,
        agentOnly: !flags.all,
      });
      break;
    case "activate":
      result = await apiCommand(cfg, "activate_tab", { tabId: Number(positional[0]) });
      break;
    case "close":
      result = await apiCommand(cfg, "close_tab", { tabId: Number(positional[0]) });
      break;
    case "content":
      result = await apiCommand(cfg, "get_page_content", {
        tabId,
        maxTextChars: flags["max-chars"] ? Number(flags["max-chars"]) : undefined,
        ...groupParams,
      });
      break;
    case "screenshot": {
      const format = flags.format === "png" ? "png" : "jpeg";
      const out = typeof flags.out === "string" ? flags.out : `screenshot.${format === "png" ? "png" : "jpg"}`;
      const data = await apiCommand(cfg, "screenshot", {
        tabId,
        fullPage: Boolean(flags["full-page"]),
        format,
        quality: flags.quality ? Number(flags.quality) : 75,
      });
      if (data.data) {
        const fullOut = resolve(out);
        const buf = Buffer.from(data.data, "base64");
        writeFileSync(fullOut, buf);
        result = {
          savedTo: fullOut,
          sizeBytes: buf.byteLength,
          mimeType: data.mimeType,
          url: data.url,
          fullPage: data.fullPage,
        };
      } else if (data.blobId) {
        const dl = await downloadBlob(cfg, data.blobId, out);
        result = { ...dl, mimeType: data.mimeType, url: data.url, fullPage: data.fullPage };
      } else {
        result = data;
      }
      break;
    }
    case "click":
      result = await apiCommand(cfg, "click", {
        tabId,
        ref: flags.ref,
        selector: flags.selector,
        text: flags.text,
        x: flags.x !== undefined ? Number(flags.x) : undefined,
        y: flags.y !== undefined ? Number(flags.y) : undefined,
        button: flags.button,
        clickCount: flags.count !== undefined ? Number(flags.count) : undefined,
        ...groupParams,
      });
      break;
    case "type":
      result = await apiCommand(cfg, "type_text", {
        tabId,
        text: positional[0] ?? "",
        ref: flags.ref,
        selector: flags.selector,
        clear: Boolean(flags.clear),
        pressEnter: Boolean(flags.enter),
        ...groupParams,
      });
      break;
    case "press":
      result = await apiCommand(cfg, "press_key", { tabId, key: positional[0], ...groupParams });
      break;
    case "select":
      result = await apiCommand(cfg, "select_option", {
        tabId,
        value: positional[0],
        ref: flags.ref,
        selector: flags.selector,
        ...groupParams,
      });
      break;
    case "scroll":
      result = await apiCommand(cfg, "scroll", {
        tabId,
        direction: flags.direction,
        amount: flags.amount !== undefined ? Number(flags.amount) : undefined,
        ref: flags.ref,
        selector: flags.selector,
        ...groupParams,
      });
      break;
    case "fill-form":
      result = await apiCommand(cfg, "fill_form", {
        tabId,
        fields: JSON.parse(String(flags.json || "[]")),
        submitRef: flags["submit-ref"],
        submitSelector: flags["submit-selector"],
        ...groupParams,
      });
      break;
    case "wait":
      result = await apiCommand(cfg, "wait_for", {
        tabId,
        selector: flags.selector,
        text: flags.text,
        urlIncludes: flags["url-includes"],
        timeoutMs: flags.timeout ? Number(flags.timeout) : undefined,
        ...groupParams,
      });
      break;
    case "pdf": {
      const data = await apiCommand(cfg, "fetch_pdf", { tabId, url: flags.url, ...groupParams }, 90000);
      if (data.blobId && !flags["no-out"]) {
        const out = typeof flags.out === "string" ? flags.out : data.filename || "document.pdf";
        const dl = await downloadBlob(cfg, data.blobId, out);
        result = { ...data, ...dl };
      } else {
        result = data;
      }
      break;
    }
    case "eval":
      result = await apiCommand(cfg, "eval_js", { tabId, code: positional[0], ...groupParams });
      break;
    case "clear-overlay":
      result = await apiCommand(cfg, "clear_overlay", { tabId });
      break;
    case "detach":
      result = await apiCommand(cfg, "detach_debugger", { tabId });
      break;
    case "raw":
      result = await apiCommand(cfg, positional[0], JSON.parse(positional[1] || "{}"));
      break;
    default:
      throw new Error(`Unknown command: ${cmd}. Run with --help for usage.`);
  }

  console.log(JSON.stringify(result, null, 2));
}

const isDirectRun = (() => {
  try {
    return (
      Boolean(process.argv[1]) &&
      realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
    );
  } catch {
    return true;
  }
})();

if (isDirectRun) {
  main().catch((err) => {
    console.error(`Error: ${err.message || err}`);
    process.exit(1);
  });
}
