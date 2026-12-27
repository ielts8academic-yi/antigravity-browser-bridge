#!/usr/bin/env node
// Optional zero-dependency stdio MCP proxy forwarding JSON-RPC requests to your Cloudflare Worker /mcp endpoint.
// Useful in Antigravity CLI, IDE, or desktop App if you prefer local stdio transport.

import readline from "node:readline";

const BRIDGE_URL = (process.env.BRIDGE_URL || "").trim().replace(/\/+$/, "");
const BRIDGE_TOKEN = (process.env.BRIDGE_TOKEN || "").trim();
const BRIDGE_ROOM = (process.env.BRIDGE_ROOM || "default").trim() || "default";

if (!BRIDGE_URL) {
  console.error("Missing BRIDGE_URL environment variable");
  process.exit(1);
}

const roomQuery = BRIDGE_ROOM === "default" ? "" : `?room=${encodeURIComponent(BRIDGE_ROOM)}`;
const endpoint = `${BRIDGE_URL}/mcp${roomQuery}`;

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on("line", async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    process.stdout.write(
      JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }) + "\n"
    );
    return;
  }

  try {
    const headers = { "Content-Type": "application/json" };
    if (BRIDGE_TOKEN) headers["Authorization"] = `Bearer ${BRIDGE_TOKEN}`;

    const res = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(parsed),
    });

    if (res.status === 202 || res.status === 204) return;
    const text = await res.text();
    if (text) process.stdout.write(text.trim() + "\n");
  } catch (err) {
    if (parsed && Object.prototype.hasOwnProperty.call(parsed, "id")) {
      process.stdout.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: parsed.id,
          error: { code: -32000, message: String(err?.message || err) },
        }) + "\n"
      );
    }
  }
});
