import { DurableObject } from "cloudflare:workers";

export interface Env {
  BRIDGE_HUB: DurableObjectNamespace<BridgeHub>;
  RELAY_TOKEN: string;
  AGENT_TOKEN?: string;
}

interface WsAttachment {
  authenticated: boolean;
  room: string;
  connectedAt: number;
  lastSeen: number;
  authDeadline: number;
  browserInfo?: {
    browser?: string;
    extensionVersion?: string;
    userAgent?: string;
    platform?: string;
  };
}

interface PendingCommand {
  resolve: (value: ExtensionResponse) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  ws: WebSocket;
}

interface ExtensionResponse {
  ok: boolean;
  data?: unknown;
  error?: string;
}

const MAX_CHUNK_BYTES = 1024 * 1024; // 1 MiB per chunk
const MAX_BLOB_BYTES = 30 * 1024 * 1024; // 30 MiB per PDF/blob
const BLOB_TTL_MS = 30 * 60 * 1000; // 30 minutes
const AUTH_TIMEOUT_MS = 8000;
const MAX_UNAUTH_SOCKETS = 5;

export async function timingSafeEqualStr(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const ba = new Uint8Array(ha);
  const bb = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < ba.length; i++) {
    diff |= ba[i] ^ bb[i];
  }
  return diff === 0;
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  const maybe = bytes as Uint8Array & { toBase64?: () => string };
  if (typeof maybe.toBase64 === "function") {
    return maybe.toBase64();
  }
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)));
  }
  return btoa(parts.join(""));
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

export class BridgeHub extends DurableObject<Env> {
  private pending = new Map<string, PendingCommand>();
  private authTimers = new WeakMap<WebSocket, ReturnType<typeof setTimeout>>();
  private consecutiveTimeouts = new WeakMap<WebSocket, number>();
  private evictedSockets = new WeakSet<WebSocket>();
  private lastPruneAt = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Keepalive ping/pong runs at the edge without waking the Durable Object
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    this.ctx.blockConcurrencyWhile(async () => {
      this.initSchema();
    });
  }

  private clearAuthTimer(ws: WebSocket): void {
    const timer = this.authTimers.get(ws);
    if (timer) {
      clearTimeout(timer);
      this.authTimers.delete(ws);
    }
  }

  private isSocketOpen(ws: WebSocket): boolean {
    if (this.evictedSockets.has(ws)) return false;
    // readyState === 1 is OPEN; guard defensively for minimal test mocks
    return typeof ws.readyState !== "number" || ws.readyState === 1;
  }

  private evictSocket(ws: WebSocket, code: number, closeReason: string, rejectReason: string): void {
    this.evictedSockets.add(ws);
    this.clearAuthTimer(ws);
    this.rejectPendingForSocket(ws, rejectReason);
    try {
      ws.close(code, closeReason);
    } catch {
      // ignore
    }
  }

  private initSchema(): void {
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS blobs (
        id TEXT PRIMARY KEY,
        mime_type TEXT NOT NULL,
        filename TEXT NOT NULL,
        total_chunks INTEGER NOT NULL,
        total_bytes INTEGER NOT NULL DEFAULT 0,
        received_chunks INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS blob_chunks (
        blob_id TEXT NOT NULL,
        chunk_index INTEGER NOT NULL,
        data BLOB NOT NULL,
        PRIMARY KEY (blob_id, chunk_index)
      );
    `);
    try {
      this.ctx.storage.sql.exec(`ALTER TABLE blobs ADD COLUMN received_chunks INTEGER NOT NULL DEFAULT 0`);
    } catch {
      // Column already exists on upgraded Durable Objects
    }
  }

  private getActiveExtensionSocket(): { ws: WebSocket; attachment: WsAttachment } | null {
    const sockets = this.ctx.getWebSockets("ext");
    let newest: { ws: WebSocket; attachment: WsAttachment } | null = null;
    const now = Date.now();

    for (const ws of sockets) {
      if (!this.isSocketOpen(ws)) continue;
      const att = ws.deserializeAttachment() as WsAttachment | null;
      if (!att) continue;
      if (!att.authenticated) {
        if (now > att.authDeadline) {
          this.evictedSockets.add(ws);
          this.clearAuthTimer(ws);
          try {
            ws.close(4001, "Auth timeout");
          } catch {
            // ignore
          }
        }
        continue;
      }
      if (!newest || att.connectedAt >= newest.attachment.connectedAt) {
        newest = { ws, attachment: att };
      }
    }
    return newest;
  }

  private rejectPendingForSocket(ws: WebSocket, reason: string): void {
    for (const [id, entry] of this.pending.entries()) {
      if (entry.ws === ws) {
        clearTimeout(entry.timer);
        this.pending.delete(id);
        entry.reject(new Error(reason));
      }
    }
  }

  private pruneExpiredBlobs(): void {
    const now = Date.now();
    this.ctx.storage.sql.exec(
      `DELETE FROM blob_chunks WHERE blob_id IN (SELECT id FROM blobs WHERE expires_at <= ?)`,
      now
    );
    this.ctx.storage.sql.exec(`DELETE FROM blobs WHERE expires_at <= ?`, now);
  }

  private async scheduleCleanupAlarm(): Promise<void> {
    const row = this.ctx.storage.sql
      .exec(`SELECT MIN(expires_at) AS next_exp FROM blobs`)
      .toArray()[0] as { next_exp: number | null } | undefined;
    if (row && typeof row.next_exp === "number") {
      await this.ctx.storage.setAlarm(Math.max(Date.now() + 1000, row.next_exp));
    }
  }

  async alarm(): Promise<void> {
    this.pruneExpiredBlobs();
    await this.scheduleCleanupAlarm();
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === "/ws") {
      return this.handleWebSocketUpgrade(request, url);
    }

    if (path === "/internal/status" && request.method === "GET") {
      const active = this.getActiveExtensionSocket();
      const base: Record<string, unknown> = {
        connected: active !== null,
        room: active?.attachment.room ?? url.searchParams.get("room") ?? "default",
        browserInfo: active?.attachment.browserInfo ?? null,
        connectedAt: active?.attachment.connectedAt ?? null,
        lastSeen: active?.attachment.lastSeen ?? null,
        lastSeenAgeMs: active ? Math.max(0, Date.now() - active.attachment.lastSeen) : null,
        pendingCommands: this.pending.size,
      };

      if (active && url.searchParams.get("live") === "1") {
        const probeSocket = active.ws;
        const hadOtherPending = this.pending.size > 0;
        try {
          const liveRes = await this.sendCommand("get_status", {}, 4000);
          if (liveRes.ok && liveRes.data && typeof liveRes.data === "object") {
            const live = liveRes.data as Record<string, unknown>;
            base.paused = Boolean(live.paused);
            base.allowEval = Boolean(live.allowEval);
            base.activeTab = live.activeTab ?? null;
            if (typeof live.browser === "string") base.browser = live.browser;
            if (typeof live.extensionVersion === "string") {
              base.extensionVersion = live.extensionVersion;
            }
            if (typeof live.autoGroupTabs === "boolean") base.autoGroupTabs = live.autoGroupTabs;
            if (typeof live.defaultGroupTitle === "string") {
              base.defaultGroupTitle = live.defaultGroupTitle;
            }
            if (typeof live.defaultGroupColor === "string") {
              base.defaultGroupColor = live.defaultGroupColor;
            }
            if (typeof live.showAgentCursor === "boolean") {
              base.showAgentCursor = live.showAgentCursor;
            }
            if (typeof live.cursorGlideMs === "number") {
              base.cursorGlideMs = live.cursorGlideMs;
            }
            if (typeof live.hideOverlayInScreenshots === "boolean") {
              base.hideOverlayInScreenshots = live.hideOverlayInScreenshots;
            }
            if (typeof live.followAgent === "boolean") base.followAgent = live.followAgent;
            if (Array.isArray(live.agentGroups)) base.agentGroups = live.agentGroups;
          } else if (!liveRes.ok) {
            base.liveError = liveRes.error || "Extension status query failed";
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          base.liveError = msg;

          // If the live probe timed out while no other commands were saturating the extension,
          // and this socket is still the active socket, evict it as a zombie so future commands
          // fail fast (503) and a half-open extension cleanly reconnects.
          const current = this.getActiveExtensionSocket();
          if (!hadOtherPending && current && current.ws === probeSocket && msg.includes("Timed out")) {
            this.evictSocket(
              probeSocket,
              4002,
              "Liveness probe timeout",
              "Extension failed liveness probe; closing stale socket"
            );
            base.connected = false;
            base.evictedStaleSocket = true;
          }
        }
      }

      return jsonResponse(base);
    }

    if (path === "/internal/command" && request.method === "POST") {
      const body = (await request.json().catch(() => null)) as {
        action?: string;
        params?: Record<string, unknown>;
        timeoutMs?: number;
      } | null;

      if (!body || typeof body.action !== "string" || !body.action.trim()) {
        return jsonResponse({ ok: false, error: "Missing action string" }, 400);
      }

      const timeoutMs = Math.min(Math.max(Number(body.timeoutMs) || 45000, 1000), 120000);
      try {
        const result = await this.sendCommand(body.action, body.params ?? {}, timeoutMs);
        return jsonResponse(result, result.ok ? 200 : 502);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const isDisconnected =
          msg.includes("No browser extension connected") ||
          /after close|websocket.*closed|not open/i.test(msg);
        return jsonResponse({ ok: false, error: msg }, isDisconnected ? 503 : 504);
      }
    }

    const chunkMatch = path.match(/^\/internal\/blob\/([a-zA-Z0-9_-]{8,80})\/chunk$/);
    if (chunkMatch && request.method === "POST") {
      return this.handleBlobChunk(chunkMatch[1], request);
    }

    const blobMatch = path.match(/^\/internal\/blob\/([a-zA-Z0-9_-]{8,80})$/);
    if (blobMatch) {
      if (request.method === "GET") {
        return this.handleBlobGet(blobMatch[1], url.searchParams.get("format") === "base64");
      }
      if (request.method === "DELETE") {
        return this.handleBlobDelete(blobMatch[1]);
      }
    }

    return jsonResponse({ ok: false, error: "Not found" }, 404);
  }

  private handleWebSocketUpgrade(request: Request, url: URL): Response {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return jsonResponse({ ok: false, error: "Expected WebSocket upgrade" }, 426);
    }

    // Limit unauthenticated sockets to protect free-tier resources
    const now = Date.now();
    let unauthCount = 0;
    for (const s of this.ctx.getWebSockets("ext")) {
      if (!this.isSocketOpen(s)) continue;
      const att = s.deserializeAttachment() as WsAttachment | null;
      if (!att || !att.authenticated) {
        if (att && now > att.authDeadline) {
          this.evictedSockets.add(s);
          this.clearAuthTimer(s);
          try {
            s.close(4001, "Auth timeout");
          } catch {
            // ignore
          }
        } else {
          unauthCount++;
        }
      }
    }
    if (unauthCount >= MAX_UNAUTH_SOCKETS) {
      return jsonResponse({ ok: false, error: "Too many pending connections" }, 429);
    }

    const room = url.searchParams.get("room") || "default";
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    this.ctx.acceptWebSocket(server, ["ext"]);
    const attachment: WsAttachment = {
      authenticated: false,
      room,
      connectedAt: now,
      lastSeen: now,
      authDeadline: now + AUTH_TIMEOUT_MS,
    };
    server.serializeAttachment(attachment);

    // Close if client never authenticates inside the deadline; cleared immediately on auth_ok so DO can hibernate
    const timer = setTimeout(() => {
      this.authTimers.delete(server);
      try {
        const current = server.deserializeAttachment() as WsAttachment | null;
        if (current && !current.authenticated) {
          this.evictedSockets.add(server);
          server.close(4001, "Authentication timeout");
        }
      } catch {
        // socket already closed
      }
    }, AUTH_TIMEOUT_MS);
    this.authTimers.set(server, timer);

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== "string") {
      this.evictedSockets.add(ws);
      this.clearAuthTimer(ws);
      ws.close(4003, "Text JSON frames required");
      return;
    }

    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(message) as Record<string, unknown>;
    } catch {
      ws.send(JSON.stringify({ type: "error", error: "Invalid JSON" }));
      return;
    }

    const att = ws.deserializeAttachment() as WsAttachment | null;
    if (!att) {
      this.evictedSockets.add(ws);
      this.clearAuthTimer(ws);
      ws.close(4001, "Missing session state");
      return;
    }

    if (!att.authenticated) {
      this.clearAuthTimer(ws);
      if (Date.now() > att.authDeadline) {
        this.evictedSockets.add(ws);
        ws.close(4001, "Authentication timeout");
        return;
      }
      if (msg.type !== "auth" || typeof msg.token !== "string" || !this.env.RELAY_TOKEN) {
        this.evictedSockets.add(ws);
        ws.close(4001, "Authentication required");
        return;
      }
      const valid = await timingSafeEqualStr(msg.token, this.env.RELAY_TOKEN);
      if (!valid) {
        this.evictedSockets.add(ws);
        ws.send(JSON.stringify({ type: "auth_error", error: "Invalid RELAY_TOKEN" }));
        ws.close(4001, "Invalid token");
        return;
      }

      // Replace any older authenticated socket in this room
      for (const other of this.ctx.getWebSockets("ext")) {
        if (other === ws) continue;
        const otherAtt = other.deserializeAttachment() as WsAttachment | null;
        if (otherAtt?.authenticated) {
          this.evictSocket(
            other,
            4000,
            "Replaced by newer connection",
            "Extension reconnected on a newer socket"
          );
        }
      }

      const now = Date.now();
      const updated: WsAttachment = {
        ...att,
        authenticated: true,
        connectedAt: now,
        lastSeen: now,
        browserInfo:
          msg.browserInfo && typeof msg.browserInfo === "object"
            ? (msg.browserInfo as WsAttachment["browserInfo"])
            : undefined,
      };
      ws.serializeAttachment(updated);
      ws.send(
        JSON.stringify({
          type: "auth_ok",
          room: updated.room,
          serverTime: now,
        })
      );
      return;
    }

    // Authenticated messages
    if (msg.type === "heartbeat") {
      this.consecutiveTimeouts.set(ws, 0);
      ws.serializeAttachment({ ...att, lastSeen: Date.now() });
      return;
    }

    if (msg.type === "res" && typeof msg.id === "string") {
      ws.serializeAttachment({ ...att, lastSeen: Date.now() });
      const pending = this.pending.get(msg.id);
      if (!pending) return; // Late response for timed-out/cancelled command must not reset consecutiveTimeouts
      this.consecutiveTimeouts.set(ws, 0);
      clearTimeout(pending.timer);
      this.pending.delete(msg.id);
      pending.resolve({
        ok: Boolean(msg.ok),
        data: msg.data,
        error: typeof msg.error === "string" ? msg.error : undefined,
      });
    }
  }

  webSocketClose(ws: WebSocket): void {
    this.evictedSockets.add(ws);
    this.clearAuthTimer(ws);
    this.rejectPendingForSocket(ws, "Extension WebSocket closed");
  }

  webSocketError(ws: WebSocket): void {
    this.evictedSockets.add(ws);
    this.clearAuthTimer(ws);
    this.rejectPendingForSocket(ws, "Extension WebSocket error");
  }

  private async sendCommand(
    action: string,
    params: Record<string, unknown>,
    timeoutMs: number
  ): Promise<ExtensionResponse> {
    const active = this.getActiveExtensionSocket();
    if (!active) {
      throw new Error(
        "No browser extension connected to this room. Open Chrome/Brave, verify the Antigravity Browser Bridge extension is Connected, and try again."
      );
    }

    const id = crypto.randomUUID();
    return new Promise<ExtensionResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        if (this.isSocketOpen(active.ws)) {
          try {
            active.ws.send(JSON.stringify({ type: "cancel", id, reason: "timeout" }));
          } catch {
            this.evictedSockets.add(active.ws);
          }
        }
        if (action !== "wait_for" && action !== "get_status") {
          const count = (this.consecutiveTimeouts.get(active.ws) || 0) + 1;
          this.consecutiveTimeouts.set(active.ws, count);
          const current = this.getActiveExtensionSocket();
          if (count >= 2 && current && current.ws === active.ws) {
            this.evictSocket(
              active.ws,
              4002,
              "Consecutive command timeouts",
              "Extension unresponsive after consecutive timeouts; closing stale socket"
            );
          }
        }
        reject(new Error(`Timed out after ${timeoutMs}ms waiting for browser action "${action}"`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer, ws: active.ws });
      try {
        active.ws.send(JSON.stringify({ type: "cmd", id, action, params }));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        this.evictedSockets.add(active.ws);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  private async handleBlobChunk(blobId: string, request: Request): Promise<Response> {
    const contentType = (request.headers.get("Content-Type") || "").toLowerCase();
    let index: number;
    let total: number;
    let bytes: Uint8Array;
    let rawMimeType: string | null = null;
    let rawFilename: string | null = null;

    if (contentType.startsWith("application/octet-stream")) {
      index = Number(request.headers.get("X-Chunk-Index"));
      total = Number(request.headers.get("X-Chunk-Total"));
      rawMimeType = request.headers.get("X-Blob-Mime");
      const encodedName = request.headers.get("X-Blob-Filename");
      if (encodedName) {
        try {
          rawFilename = decodeURIComponent(encodedName);
        } catch {
          rawFilename = encodedName;
        }
      }
      if (!Number.isInteger(index) || !Number.isInteger(total)) {
        return jsonResponse({ ok: false, error: "Invalid X-Chunk-Index or X-Chunk-Total headers" }, 400);
      }
      const buf = await request.arrayBuffer();
      bytes = new Uint8Array(buf);
    } else {
      const body = (await request.json().catch(() => null)) as {
        index?: number;
        total?: number;
        data?: string;
        mimeType?: string;
        filename?: string;
      } | null;

      if (
        !body ||
        !Number.isInteger(body.index) ||
        !Number.isInteger(body.total) ||
        typeof body.data !== "string"
      ) {
        return jsonResponse({ ok: false, error: "Invalid chunk payload" }, 400);
      }

      index = body.index as number;
      total = body.total as number;
      rawMimeType = typeof body.mimeType === "string" ? body.mimeType : null;
      rawFilename = typeof body.filename === "string" ? body.filename : null;

      try {
        bytes = base64ToBytes(body.data);
      } catch {
        return jsonResponse({ ok: false, error: "Invalid base64 chunk" }, 400);
      }
    }

    if (total < 1 || total > 100 || index < 0 || index >= total) {
      return jsonResponse({ ok: false, error: "Invalid chunk index or total" }, 400);
    }

    if (bytes.byteLength > MAX_CHUNK_BYTES) {
      return jsonResponse({ ok: false, error: `Chunk exceeds ${MAX_CHUNK_BYTES} bytes` }, 413);
    }

    const now = Date.now();
    if (index === 0 || now - this.lastPruneAt > 60_000) {
      this.pruneExpiredBlobs();
      this.lastPruneAt = now;
    }

    const expiresAt = now + BLOB_TTL_MS;
    const existing = this.ctx.storage.sql
      .exec(`SELECT id, total_bytes, total_chunks, received_chunks FROM blobs WHERE id = ?`, blobId)
      .toArray()[0] as
      | { id: string; total_bytes: number; total_chunks: number; received_chunks: number }
      | undefined;

    let prevSz = 0;
    let isNewChunk = true;
    let baseTotalBytes = 0;
    let baseReceivedChunks = 0;

    if (!existing) {
      if (bytes.byteLength > MAX_BLOB_BYTES) {
        return jsonResponse({ ok: false, error: `Blob exceeds ${MAX_BLOB_BYTES} bytes` }, 413);
      }
      const mimeType =
        rawMimeType && rawMimeType.length <= 120
          ? rawMimeType.replace(/[\r\n]+/g, "").trim() || "application/octet-stream"
          : "application/octet-stream";
      const cleanedName =
        rawFilename && rawFilename.length <= 180
          ? rawFilename.replace(/[^\w.\-() ]+/g, "_").replace(/^[.\s]+/, "")
          : "";
      const filename = cleanedName || "file.bin";
      this.ctx.storage.sql.exec(
        `INSERT INTO blobs (id, mime_type, filename, total_chunks, total_bytes, received_chunks, created_at, expires_at) VALUES (?, ?, ?, ?, 0, 0, ?, ?)`,
        blobId,
        mimeType,
        filename,
        total,
        now,
        expiresAt
      );
    } else if (existing.total_chunks !== total) {
      return jsonResponse({ ok: false, error: "total_chunks mismatch for blobId" }, 409);
    } else {
      const prevChunk = this.ctx.storage.sql
        .exec(
          `SELECT length(data) AS sz FROM blob_chunks WHERE blob_id = ? AND chunk_index = ?`,
          blobId,
          index
        )
        .toArray()[0] as { sz: number } | undefined;
      if (prevChunk) {
        prevSz = prevChunk.sz;
        isNewChunk = false;
      }
      baseTotalBytes = existing.total_bytes;
      baseReceivedChunks = existing.received_chunks;
      // Backfill received_chunks accurately if migrating an in-flight legacy blob row
      if (baseReceivedChunks === 0 && baseTotalBytes > 0) {
        const cnt = this.ctx.storage.sql
          .exec(`SELECT COUNT(*) AS cnt FROM blob_chunks WHERE blob_id = ?`, blobId)
          .toArray()[0] as { cnt: number };
        baseReceivedChunks = cnt.cnt;
      }
      const projectedBytes = baseTotalBytes - prevSz + bytes.byteLength;
      if (projectedBytes > MAX_BLOB_BYTES) {
        return jsonResponse({ ok: false, error: `Blob exceeds ${MAX_BLOB_BYTES} bytes` }, 413);
      }
    }

    const nextTotalBytes = baseTotalBytes - prevSz + bytes.byteLength;
    const nextReceivedChunks = baseReceivedChunks + (isNewChunk ? 1 : 0);

    const exactBuffer =
      bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
        ? bytes.buffer
        : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);

    this.ctx.storage.sql.exec(
      `INSERT OR REPLACE INTO blob_chunks (blob_id, chunk_index, data) VALUES (?, ?, ?)`,
      blobId,
      index,
      exactBuffer
    );

    this.ctx.storage.sql.exec(
      `UPDATE blobs SET total_bytes = ?, received_chunks = ?, expires_at = ? WHERE id = ?`,
      nextTotalBytes,
      nextReceivedChunks,
      expiresAt,
      blobId
    );

    if (!existing) {
      await this.scheduleCleanupAlarm();
    }

    return jsonResponse({
      ok: true,
      blobId,
      receivedChunks: nextReceivedChunks,
      totalChunks: total,
      totalBytes: nextTotalBytes,
      complete: nextReceivedChunks === total,
    });
  }

  private handleBlobGet(blobId: string, asBase64: boolean): Response {
    this.pruneExpiredBlobs();
    const meta = this.ctx.storage.sql
      .exec(
        `SELECT id, mime_type, filename, total_chunks, total_bytes, expires_at FROM blobs WHERE id = ?`,
        blobId
      )
      .toArray()[0] as
      | {
          id: string;
          mime_type: string;
          filename: string;
          total_chunks: number;
          total_bytes: number;
          expires_at: number;
        }
      | undefined;

    if (!meta) {
      return jsonResponse({ ok: false, error: "Blob not found or expired" }, 404);
    }

    const cntRow = this.ctx.storage.sql
      .exec(`SELECT COUNT(*) AS cnt FROM blob_chunks WHERE blob_id = ?`, blobId)
      .toArray()[0] as { cnt: number };

    if (cntRow.cnt < meta.total_chunks) {
      return jsonResponse(
        { ok: false, error: `Blob incomplete (${cntRow.cnt}/${meta.total_chunks} chunks)` },
        409
      );
    }

    if (asBase64) {
      if (meta.total_bytes > 5 * 1024 * 1024) {
        return jsonResponse({ ok: false, error: "Blob too large for inline base64" }, 413);
      }
      const rows = this.ctx.storage.sql
        .exec(`SELECT data FROM blob_chunks WHERE blob_id = ? ORDER BY chunk_index ASC`, blobId)
        .toArray() as { data: ArrayBuffer }[];
      const full = new Uint8Array(meta.total_bytes);
      let offset = 0;
      for (const r of rows) {
        const part = new Uint8Array(r.data);
        full.set(part, offset);
        offset += part.byteLength;
      }
      return jsonResponse({
        ok: true,
        blobId: meta.id,
        mimeType: meta.mime_type,
        filename: meta.filename,
        sizeBytes: meta.total_bytes,
        data: bytesToBase64(full),
      });
    }

    // Stream chunks sequentially to stay well under Worker memory limits
    const sql = this.ctx.storage.sql;
    let nextIdx = 0;
    const totalChunks = meta.total_chunks;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (nextIdx >= totalChunks) {
          controller.close();
          return;
        }
        const row = sql
          .exec(
            `SELECT data FROM blob_chunks WHERE blob_id = ? AND chunk_index = ?`,
            blobId,
            nextIdx
          )
          .toArray()[0] as { data: ArrayBuffer } | undefined;
        nextIdx++;
        if (!row) {
          controller.error(new Error("Missing blob chunk"));
          return;
        }
        controller.enqueue(new Uint8Array(row.data));
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": meta.mime_type,
        "Content-Length": String(meta.total_bytes),
        "Content-Disposition": `attachment; filename="${meta.filename}"`,
        "Cache-Control": "no-store",
      },
    });
  }

  private handleBlobDelete(blobId: string): Response {
    this.ctx.storage.sql.exec(`DELETE FROM blob_chunks WHERE blob_id = ?`, blobId);
    this.ctx.storage.sql.exec(`DELETE FROM blobs WHERE id = ?`, blobId);
    return jsonResponse({ ok: true, deleted: blobId });
  }
}
