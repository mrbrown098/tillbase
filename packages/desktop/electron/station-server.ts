import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { StationGateway } from "@tillbase/core";
import { SECURITY, first, isLoopback, originIs, phoneKey, sameOrigin } from "./owner-view-server.js";
import { stationPage } from "./station-page.js";
import { MAX_POS_BODY, type StationPosHub } from "./station-pos.js";

/**
 * Stations over HTTP, in this same process (ADR 0001). Off until the owner switches it on in settings.
 *
 *  - POST /api/station/<op> with JSON (pair, connect, me, board, changes, setStatus, itemStatus, bump, recent, recall). The session goes in `Authorization: Bearer <session>`, never in the address.
 *  - GET  /api/station/events: a live stream (Server-Sent Events) that says when the board changed. A screen that cannot hold a stream polls `changes` instead.
 *  - GET  / : a built-in kitchen screen for any browser.
 *  - Same rules as the owner phone view: 127.0.0.1 unless the owner chose the shop network, no CORS, a foreign Origin is refused, security headers,
 *    the gateway's per-address lock-outs, and tunnel mode (only when the owner typed a tunnel host) reads the forwarded headers only from this computer.
 *  - Plain HTTP on the shop's WiFi is not encrypted, and the app says so next to the switch.
 */
export interface StationServerOptions {
  gateway: StationGateway;
  /** The shop API for counter and office stations (ADR 0002). Without it, /api/pos answers 404. */
  pos?: StationPosHub;
  config: () => { enabled: boolean; port: number; lan: boolean; tunnelHost?: string | null };
  log?: (line: string) => void;
}

const MAX_BODY = 2 * 1024;
const MAX_STREAMS = 30;
const TICK_MS = 1_000;
const PING_EVERY_TICKS = 15;
const STATUS: Record<string, number> = { DISABLED: 503, BAD_REQUEST: 400, RATE_LIMITED: 429, UNAUTHORIZED: 401, PAIRING_INVALID: 401, FORBIDDEN: 403, NOT_AVAILABLE: 404, REJECTED: 422 };
const OPS = new Set(["pair", "connect", "me", "board", "changes", "setStatus", "itemStatus", "bump", "recent", "recall"]);

interface Stream { res: ServerResponse; session: string; last: number; ticks: number }

export class StationServer {
  private server: Server | null = null;
  private listening: { host: string; port: number } | null = null;
  private busy: Promise<void> = Promise.resolve();
  private trouble: string | null = null;
  private readonly streams = new Set<Stream>();
  private ticker: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly opts: StationServerOptions) {}

  address(): { host: string; port: number } | null { return this.listening; }
  problem(): string | null { return this.trouble; }
  /** How many live screens are connected right now. */
  streamCount(): number { return this.streams.size; }

  sync(): Promise<void> {
    this.busy = this.busy.then(() => this.apply()).catch((e: NodeJS.ErrnoException) => {
      this.opts.log?.(`Stations: ${e.message}`);
      const port = this.opts.config().port;
      this.trouble = e.code === "EADDRINUSE" ? `Port ${port} is already used by another program. Choose a different port.`
        : e.code === "EACCES" ? `This computer does not allow using port ${port}. Choose a different port.`
        : e.code === "EADDRNOTAVAIL" ? "This computer's network address is not available right now. Check the network and try again."
        : "Stations could not start. Try a different port.";
    });
    return this.busy;
  }
  close(): Promise<void> { this.busy = this.busy.then(() => this.stop()); return this.busy; }

  private async apply(): Promise<void> {
    const c = this.opts.config();
    const host = c.lan ? "0.0.0.0" : "127.0.0.1";
    this.trouble = null;
    if (!c.enabled) return this.stop();
    if (this.listening && this.listening.host === host && this.listening.port === c.port) return;
    await this.stop();
    const server = createServer((req, res) => this.onRequest(req, res));
    server.headersTimeout = 10_000;
    server.requestTimeout = 0; // a live stream stays open; the body of a POST is limited by size instead
    server.keepAliveTimeout = 5_000;
    server.maxHeadersCount = 50;
    server.maxConnections = 100;
    await new Promise<void>((ok, fail) => { server.once("error", fail); server.listen(c.port, host, () => { server.off("error", fail); ok(); }); });
    server.on("error", (e) => this.opts.log?.(`Stations: ${e.message}`));
    this.server = server;
    this.listening = { host, port: (server.address() as { port: number }).port };
    this.opts.log?.(`Stations listening on ${host}:${this.listening.port}`);
  }

  private stop(): Promise<void> {
    const s = this.server;
    this.server = null;
    this.listening = null;
    this.endStreams();
    if (!s) return Promise.resolve();
    return new Promise((ok) => { s.close(() => ok()); s.closeAllConnections(); });
  }

  private send(res: ServerResponse, status: number, body: string, type: string, extra: Record<string, string> = {}): void {
    res.writeHead(status, { ...SECURITY, "Content-Type": type, "Content-Length": Buffer.byteLength(body), ...extra });
    res.end(body);
  }
  private json(res: ServerResponse, status: number, value: unknown, extra: Record<string, string> = {}): void {
    this.send(res, status, JSON.stringify(value), "application/json; charset=utf-8", { "Cache-Control": "no-store", ...extra });
  }
  private deny(res: ServerResponse, status: number, message: string): void { this.json(res, status, { ok: false, code: "BAD_REQUEST", message }); }

  private onRequest(req: IncomingMessage, res: ServerResponse): void {
    try {
      const via = this.viaTunnel(req);
      if (via === "wrong-host") return this.deny(res, 421, "Not allowed");
      const origin = req.headers.origin;
      if (via) {
        if (via.proto !== "https") return this.deny(res, 403, "Use the https address");
        if (origin !== undefined && !originIs(origin, via.host)) return this.deny(res, 403, "Not allowed");
      } else if (origin !== undefined && !sameOrigin(origin, req.headers.host)) return this.deny(res, 403, "Not allowed");
      if (req.method === "OPTIONS") return this.json(res, 405, { ok: false, code: "BAD_REQUEST", message: "Not allowed" }, { Allow: "GET, HEAD, POST" });
      const url = new URL(req.url ?? "/", "http://local");
      const client = via ? via.client : req.socket.remoteAddress ?? "unknown";
      // For a service manager or a monitor: says the server is up, nothing else.
      if (url.pathname === "/healthz") return this.send(res, 200, req.method === "HEAD" ? "" : "ok", "text/plain; charset=utf-8", { "Cache-Control": "no-store" });
      if (url.pathname === "/api/station/events") return this.events(req, res, client);
      if (url.pathname.startsWith("/api/pos/")) return this.pos(req, res, url.pathname, client);
      if (url.pathname.startsWith("/api/")) return this.api(req, res, url.pathname, client);
      if (req.method !== "GET" && req.method !== "HEAD") return this.json(res, 405, { ok: false, code: "BAD_REQUEST", message: "Not allowed" }, { Allow: "GET, HEAD, POST" });
      const rel = url.pathname === "/" ? "/index.html" : url.pathname;
      const f = stationPage[rel];
      if (!f) return this.send(res, 404, "Not found", "text/plain; charset=utf-8", { "Cache-Control": "no-store" });
      return this.send(res, 200, req.method === "HEAD" ? "" : f.body, f.type, { "Cache-Control": "no-cache" });
    } catch {
      if (!res.headersSent) this.deny(res, 500, "That request could not be answered");
    }
  }

  private viaTunnel(req: IncomingMessage): { host: string; proto: string; client: string } | "wrong-host" | null {
    const tunnel = this.opts.config().tunnelHost;
    if (!tunnel || !isLoopback(req.socket.remoteAddress)) return null;
    const xff = first(req.headers["x-forwarded-for"], true);
    if (!xff) return null;
    const host = (first(req.headers["x-forwarded-host"]) ?? req.headers.host ?? "").toLowerCase();
    if (host !== tunnel) return "wrong-host";
    return { host, proto: (first(req.headers["x-forwarded-proto"]) ?? "").toLowerCase(), client: `tunnel:${phoneKey(xff)}` };
  }

  private api(req: IncomingMessage, res: ServerResponse, path: string, key: string): void {
    const m = /^\/api\/station\/([A-Za-z]+)$/.exec(path);
    if (!m || !OPS.has(m[1]!)) return this.deny(res, 404, "Unknown request");
    if (req.method !== "POST") return this.json(res, 405, { ok: false, code: "BAD_REQUEST", message: "Use POST" }, { Allow: "POST" });
    if (!/^application\/json\b/i.test(req.headers["content-type"] ?? "")) return this.deny(res, 415, "Send JSON");
    const chunks: Buffer[] = [];
    let size = 0;
    let dead = false;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) { dead = true; this.json(res, 413, { ok: false, code: "BAD_REQUEST", message: "Too large" }, { Connection: "close" }); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => {
      if (dead) return;
      let body: Record<string, unknown>;
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as unknown;
        if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
        body = parsed as Record<string, unknown>;
      } catch { return this.deny(res, 400, "That request could not be read"); }
      const bearer = /^Bearer (\S+)$/.exec(req.headers.authorization ?? "");
      delete body.session; // a session is accepted in the header only, so it never ends up in a log or a saved request body
      const r = this.opts.gateway.handle({ ...body, op: m[1]!, ...(bearer ? { session: bearer[1] } : {}) } as never, key);
      if (r.ok) return this.json(res, 200, r);
      this.json(res, STATUS[r.code] ?? 400, r, r.retryAfterSec ? { "Retry-After": String(Math.ceil(r.retryAfterSec)) } : {});
    });
    req.on("error", () => { if (!res.headersSent) this.deny(res, 400, "That request could not be read"); });
  }

  /** POST /api/pos/<method>: the shop API for a counter or office station. Session in the header only. */
  private pos(req: IncomingMessage, res: ServerResponse, path: string, key: string): void {
    const hub = this.opts.pos;
    const m = /^\/api\/pos\/([A-Za-z]{1,60})$/.exec(path);
    if (!hub || !m) return this.deny(res, 404, "Unknown request");
    if (req.method !== "POST") return this.json(res, 405, { ok: false, code: "BAD_REQUEST", message: "Use POST" }, { Allow: "POST" });
    if (!/^application\/json\b/i.test(req.headers["content-type"] ?? "")) return this.deny(res, 415, "Send JSON");
    if (!this.opts.config().enabled) return this.json(res, 503, { ok: false, code: "DISABLED", message: "Stations are switched off on the shop computer" });
    const chunks: Buffer[] = [];
    let size = 0;
    let dead = false;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_POS_BODY) { dead = true; this.json(res, 413, { ok: false, code: "BAD_REQUEST", message: "Too large" }, { Connection: "close" }); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => {
      if (dead) return;
      let body: { args?: unknown; requestId?: unknown };
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as unknown;
        if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
        body = parsed as { args?: unknown; requestId?: unknown };
      } catch { return this.deny(res, 400, "That request could not be read"); }
      const bearer = /^Bearer (\S+)$/.exec(req.headers.authorization ?? "");
      hub.call(bearer?.[1] ?? "", m[1]!, body, key).then((r) => {
        if (r.ok) return this.json(res, 200, r);
        this.json(res, STATUS[r.code] ?? 400, r, r.retryAfterSec ? { "Retry-After": String(Math.ceil(r.retryAfterSec)) } : {});
      }).catch(() => { if (!res.headersSent) this.deny(res, 500, "That request could not be answered"); });
    });
    req.on("error", () => { if (!res.headersSent) this.deny(res, 400, "That request could not be read"); });
  }

  /** A live stream: `event: cursor` whenever the board changed, a comment every 15 seconds, and `event: end` when the station is removed. */
  private events(req: IncomingMessage, res: ServerResponse, key: string): void {
    if (req.method !== "GET") return this.json(res, 405, { ok: false, code: "BAD_REQUEST", message: "Use GET" }, { Allow: "GET" });
    const bearer = /^Bearer (\S+)$/.exec(req.headers.authorization ?? "");
    const session = bearer?.[1] ?? "";
    // Authenticating through the gateway counts wrong sessions against the same lock-outs as any other request; "changes" also proves the station may follow the kitchen.
    const check = this.opts.gateway.handle({ op: "changes", session, since: 0 }, key);
    if (!check.ok) return this.json(res, STATUS[check.code] ?? 400, check, check.retryAfterSec ? { "Retry-After": String(Math.ceil(check.retryAfterSec)) } : {});
    if (this.streams.size >= MAX_STREAMS) return this.json(res, 503, { ok: false, code: "BAD_REQUEST", message: "Too many screens are connected" });
    res.writeHead(200, { ...SECURITY, "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive", "X-Accel-Buffering": "no" });
    const cursor = this.opts.gateway.cursor();
    res.write(`retry: 3000\nevent: cursor\ndata: ${JSON.stringify({ cursor })}\n\n`);
    const s: Stream = { res, session, last: cursor, ticks: 0 };
    this.streams.add(s);
    res.on("close", () => { this.streams.delete(s); if (this.streams.size === 0) this.stopTicker(); });
    this.startTicker();
  }

  private startTicker(): void {
    if (this.ticker) return;
    this.ticker = setInterval(() => {
      const cursor = this.opts.gateway.cursor();
      for (const s of [...this.streams]) {
        if (!this.opts.gateway.sessionStation(s.session)) { // removed, paired again, expired or switched off
          s.res.write(`event: end\ndata: ${JSON.stringify({ reason: "unpaired" })}\n\n`);
          s.res.end();
          this.streams.delete(s);
          continue;
        }
        if (cursor !== s.last) { s.last = cursor; s.ticks = 0; s.res.write(`event: cursor\ndata: ${JSON.stringify({ cursor })}\n\n`); }
        else if (++s.ticks >= PING_EVERY_TICKS) { s.ticks = 0; s.res.write(": ping\n\n"); }
      }
      if (this.streams.size === 0) this.stopTicker();
    }, TICK_MS);
    this.ticker.unref?.();
  }
  private stopTicker(): void { if (this.ticker) { clearInterval(this.ticker); this.ticker = null; } }
  private endStreams(): void {
    for (const s of this.streams) { try { s.res.end(); } catch { /* already gone */ } }
    this.streams.clear();
    this.stopTicker();
  }
}
