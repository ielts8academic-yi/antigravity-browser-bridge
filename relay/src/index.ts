import { BridgeHub, timingSafeEqualStr, type Env } from "./hub";
import { MCP_TOOLS } from "./tools";

export { BridgeHub };

const ROOM_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const BLOB_ID_RE = /^[a-zA-Z0-9_-]{8,80}$/;

function json(body: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
  });
}

function getRoom(request: Request, url: URL): string | null {
  const raw =
    request.headers.get("X-Bridge-Room") || url.searchParams.get("room") || "default";
  if (!ROOM_RE.test(raw)) return null;
  return raw;
}

function extractToken(request: Request): string | null {
  const auth = request.headers.get("Authorization");
  if (auth && auth.toLowerCase().startsWith("bearer ")) {
    return auth.slice(7).trim();
  }
  const custom = request.headers.get("X-Bridge-Token");
  if (custom) return custom.trim();
  return null;
}

async function verifyToken(
  request: Request,
  env: Env,
  role: "agent" | "extension" | "any"
): Promise<boolean> {
  if (!env.RELAY_TOKEN) return false;
  const provided = extractToken(request);
  if (!provided) return false;

  if (role === "any") {
    if (await timingSafeEqualStr(provided, env.RELAY_TOKEN)) return true;
    if (env.AGENT_TOKEN) return timingSafeEqualStr(provided, env.AGENT_TOKEN);
    return false;
  }
  if (role === "agent" && env.AGENT_TOKEN) {
    return timingSafeEqualStr(provided, env.AGENT_TOKEN);
  }
  return timingSafeEqualStr(provided, env.RELAY_TOKEN);
}

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

const SUPPORTED_MCP_VERSIONS = new Set(["2024-11-05", "2025-03-26", "2025-06-18"]);

async function handleMcpMessage(
  msg: JsonRpcRequest,
  hub: DurableObjectStub<BridgeHub>,
  origin: string,
  room: string
): Promise<Record<string, unknown> | null> {
  const hasId = Object.prototype.hasOwnProperty.call(msg, "id") && msg.id !== undefined;
  const id = msg.id ?? null;

  if (msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32600, message: "Invalid JSON-RPC 2.0 request" },
    };
  }

  // Notifications carry no id and expect no response body
  if (!hasId || msg.method.startsWith("notifications/")) {
    return null;
  }

  if (msg.method === "initialize") {
    const requested = typeof msg.params?.protocolVersion === "string"
      ? msg.params.protocolVersion
      : "2025-03-26";
    const protocolVersion = SUPPORTED_MCP_VERSIONS.has(requested) ? requested : "2025-03-26";
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: {
          name: "antigravity-browser-bridge",
          version: "1.3.0",
        },
        instructions:
          "Controls the user's connected Chrome/Brave browser via their local extension. Start with browser_status or browser_list_tabs. Tabs you open or act on are automatically grouped into the user's Antigravity tab group (or pass groupTitle/groupColor on browser_open_tab, or use browser_group_tabs/browser_ungroup_tabs). For automation, call browser_get_page_content to obtain element refs (e1, e2, ...), then pass refs to browser_click, browser_type, or browser_fill_form. Call browser_detach_debugger when finished to clear both the debugging banner and visual cursor overlay.",
      },
    };
  }

  if (msg.method === "ping") {
    return { jsonrpc: "2.0", id, result: {} };
  }

  if (msg.method === "tools/list") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        tools: MCP_TOOLS.map(({ name, description, inputSchema }) => ({
          name,
          description,
          inputSchema,
        })),
      },
    };
  }

  if (msg.method === "tools/call") {
    const toolName = typeof msg.params?.name === "string" ? msg.params.name : "";
    const args =
      msg.params?.arguments && typeof msg.params.arguments === "object"
        ? (msg.params.arguments as Record<string, unknown>)
        : {};

    const tool = MCP_TOOLS.find((t) => t.name === toolName);
    if (!tool) {
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32602, message: `Unknown tool: ${toolName}` },
      };
    }

    if (tool.action === "get_status") {
      const statusRes = await hub.fetch(
        `https://hub/internal/status?room=${encodeURIComponent(room)}&live=1`
      );
      const statusData = await statusRes.json();
      return {
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: JSON.stringify(statusData, null, 2) }],
        },
      };
    }

    const timeoutMs = tool.action === "fetch_pdf" ? 90000 : 45000;
    const cmdRes = await hub.fetch("https://hub/internal/command", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: tool.action, params: args, timeoutMs }),
    });
    const payload = (await cmdRes.json()) as { ok: boolean; data?: Record<string, unknown>; error?: string };

    if (!payload.ok) {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          isError: true,
          content: [{ type: "text", text: payload.error || "Browser command failed" }],
        },
      };
    }

    const data = payload.data ?? {};
    const content: Array<Record<string, unknown>> = [];

    // Return screenshot images natively via MCP image content block
    if (tool.action === "screenshot") {
      let imageBase64 = typeof data.data === "string" ? data.data : null;
      const mimeType = typeof data.mimeType === "string" ? data.mimeType : "image/jpeg";

      if (!imageBase64 && typeof data.blobId === "string" && BLOB_ID_RE.test(data.blobId)) {
        const blobRes = await hub.fetch(
          `https://hub/internal/blob/${data.blobId}?format=base64`
        );
        if (blobRes.ok) {
          const blobJson = (await blobRes.json()) as { data?: string };
          if (typeof blobJson.data === "string") {
            imageBase64 = blobJson.data;
            // Clean up screenshot blob after inlining
            await hub.fetch(`https://hub/internal/blob/${data.blobId}`, { method: "DELETE" });
          }
        }
      }

      const meta = { ...data };
      delete meta.data;
      content.push({ type: "text", text: JSON.stringify(meta, null, 2) });
      if (imageBase64) {
        content.push({ type: "image", data: imageBase64, mimeType });
      }
      return { jsonrpc: "2.0", id, result: { content } };
    }

    // Enrich PDF response with ready-to-use relay download URL
    if (tool.action === "fetch_pdf" && typeof data.blobId === "string") {
      const roomQuery = room === "default" ? "" : `?room=${encodeURIComponent(room)}`;
      const downloadUrl = `${origin}/api/blob/${data.blobId}${roomQuery}`;
      const enriched = {
        ...data,
        downloadUrl,
        note:
          "Download the PDF binary from downloadUrl with Authorization: Bearer <token> (expires in ~30 min), inspect it with view_file/pdftotext/pypdf, then optionally DELETE downloadUrl.",
      };
      content.push({ type: "text", text: JSON.stringify(enriched, null, 2) });
      return { jsonrpc: "2.0", id, result: { content } };
    }

    content.push({ type: "text", text: JSON.stringify(data, null, 2) });
    return { jsonrpc: "2.0", id, result: { content } };
  }

  return {
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: `Method not found: ${msg.method}` },
  };
}

function landingHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Antigravity Browser Bridge Relay</title>
  <style>
    body{font-family:system-ui,-apple-system,sans-serif;background:#0f1115;color:#e6edf3;display:grid;place-items:center;min-height:100vh;margin:0;padding:24px}
    .card{max-width:540px;background:#161b22;border:1px solid #30363d;border-radius:14px;padding:28px;line-height:1.55}
    h1{margin:0 0 8px;font-size:20px}
    code{background:#0d1117;border:1px solid #30363d;padding:2px 6px;border-radius:6px;font-size:13px}
    .pill{display:inline-block;background:#12261e;color:#3fb950;border:1px solid #238636;padding:2px 10px;border-radius:999px;font-size:12px;margin-bottom:14px}
    ul{padding-left:18px;color:#b1bac4}
  </style>
</head>
<body>
  <div class="card">
    <div class="pill">Relay online</div>
    <h1>Antigravity Browser Bridge</h1>
    <p>This Cloudflare Worker relays authenticated commands between any Antigravity account and your Chrome/Brave extension.</p>
    <ul>
      <li>Extension WebSocket: <code>/ws</code></li>
      <li>Agent MCP (Streamable HTTP): <code>/mcp</code></li>
      <li>Agent REST API: <code>/api/status</code>, <code>/api/command</code></li>
      <li>PDF / Binary Blobs: <code>/api/blob/:blobId</code></li>
    </ul>
    <p style="color:#8b949e;font-size:13px;margin-bottom:0">All endpoints except <code>/</code> and <code>/health</code> require your secret token.</p>
  </div>
</body>
</html>`;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === "/" && request.method === "GET") {
      return new Response(landingHtml(), {
        headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
      });
    }

    if (path === "/health" && request.method === "GET") {
      return json({
        ok: true,
        service: "antigravity-browser-bridge",
        configured: Boolean(env.RELAY_TOKEN),
      });
    }

    if (!env.RELAY_TOKEN) {
      return json(
        {
          ok: false,
          error:
            "Relay secret RELAY_TOKEN is not configured. Run: npx wrangler secret put RELAY_TOKEN",
        },
        503
      );
    }

    const room = getRoom(request, url);
    if (!room) {
      return json({ ok: false, error: "Invalid room name (use 1-64 chars: a-z, 0-9, _, -)" }, 400);
    }

    const hub = env.BRIDGE_HUB.get(env.BRIDGE_HUB.idFromName(room));

    // Extension WebSocket upgrade (authenticates via first JSON message inside DO)
    if (path === "/ws") {
      const wsUrl = new URL("https://hub/ws");
      wsUrl.searchParams.set("room", room);
      return hub.fetch(new Request(wsUrl.toString(), request));
    }

    // Extension chunk upload (PDFs and large screenshots — supports raw binary or JSON base64)
    const chunkMatch = path.match(/^\/api\/blob\/([a-zA-Z0-9_-]{8,80})\/chunk$/);
    if (chunkMatch && request.method === "POST") {
      if (!(await verifyToken(request, env, "extension"))) {
        return json({ ok: false, error: "Unauthorized" }, 401);
      }
      const forwardHeaders = new Headers();
      for (const h of [
        "Content-Type",
        "X-Chunk-Index",
        "X-Chunk-Total",
        "X-Blob-Mime",
        "X-Blob-Filename",
      ]) {
        const v = request.headers.get(h);
        if (v !== null) forwardHeaders.set(h, v);
      }
      if (!forwardHeaders.has("Content-Type")) {
        forwardHeaders.set("Content-Type", "application/json");
      }
      const bodyBuf = await request.arrayBuffer();
      return hub.fetch(`https://hub/internal/blob/${chunkMatch[1]}/chunk`, {
        method: "POST",
        headers: forwardHeaders,
        body: bodyBuf,
      });
    }

    // Agent endpoints (accept AGENT_TOKEN if set, else RELAY_TOKEN; /api/status accepts either)
    if (path === "/api/status" && request.method === "GET") {
      if (!(await verifyToken(request, env, "any"))) {
        return json({ ok: false, error: "Unauthorized" }, 401);
      }
      const liveSuffix = url.searchParams.get("live") === "1" ? "&live=1" : "";
      return hub.fetch(`https://hub/internal/status?room=${encodeURIComponent(room)}${liveSuffix}`);
    }

    if (path === "/api/command" && request.method === "POST") {
      if (!(await verifyToken(request, env, "agent"))) {
        return json({ ok: false, error: "Unauthorized" }, 401);
      }
      const body = await request.text();
      return hub.fetch("https://hub/internal/command", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
      });
    }

    const blobMatch = path.match(/^\/api\/blob\/([a-zA-Z0-9_-]{8,80})$/);
    if (blobMatch && (request.method === "GET" || request.method === "DELETE")) {
      const requiredRole = request.method === "DELETE" ? "any" : "agent";
      if (!(await verifyToken(request, env, requiredRole))) {
        return json({ ok: false, error: "Unauthorized" }, 401);
      }
      const fmt = url.searchParams.get("format") === "base64" ? "?format=base64" : "";
      return hub.fetch(`https://hub/internal/blob/${blobMatch[1]}${fmt}`, {
        method: request.method,
      });
    }

    // Stateless Streamable HTTP MCP endpoint
    if (path === "/mcp") {
      if (request.method === "GET") {
        return new Response("Use POST for Streamable HTTP MCP requests.", { status: 405 });
      }
      if (request.method === "DELETE") {
        return new Response(null, { status: 204 });
      }
      if (request.method !== "POST") {
        return json({ ok: false, error: "Method not allowed" }, 405);
      }
      if (!(await verifyToken(request, env, "agent"))) {
        return json({ ok: false, error: "Unauthorized" }, 401);
      }

      const parsed = await request.json().catch(() => null);
      if (!parsed) {
        return json({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error" },
        }, 400);
      }

      if (Array.isArray(parsed)) {
        if (parsed.length > 20) {
          return json({
            jsonrpc: "2.0",
            id: null,
            error: { code: -32600, message: "MCP batch exceeds maximum of 20 requests" },
          }, 400);
        }
        const responses: Record<string, unknown>[] = [];
        for (const item of parsed) {
          const res = await handleMcpMessage(item as JsonRpcRequest, hub, url.origin, room);
          if (res !== null) responses.push(res);
        }
        if (responses.length === 0) {
          return new Response(null, { status: 202 });
        }
        return json(responses);
      }

      const response = await handleMcpMessage(parsed as JsonRpcRequest, hub, url.origin, room);
      if (!response) {
        return new Response(null, { status: 202 });
      }
      return json(response);
    }

    return json({ ok: false, error: "Not found" }, 404);
  },
};
