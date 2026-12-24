import { isIP } from "node:net";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize, resolve, sep } from "node:path";
import type { OwnerViewGateway, OwnerViewNetwork } from "@tillbase/core";
import { fallbackPage } from "./owner-view-page.js";

/**
 * The owner phone view over HTTP, in this same process. Off until the owner switches it on in settings.
 *
 *  - Listens on 127.0.0.1 (this computer only) or, only when the owner chose it, on 0.0.0.0 (the shop's network).
 *  - POST /api/owner/<op> with a JSON body (pair, signIn, signOut, salesToday, dayClose, topItems, lowStock).
 *    A session may be sent as `Authorization: Bearer <session>` or as `session` in the body. Every read needs one.
 *  - GET / and its files: the portal's built folder if there is one, otherwise a small built-in page.
 *  - No CORS headers are ever sent, a request with a foreign Origin is refused, and every response carries
 *    security headers. Rate limits and lock-outs are the gateway's (per client address).
 *  - Tunnel mode (off unless the owner types the tunnel's host name): the tunnel program runs on this computer and connects from 127.0.0.1,
 *    so only then, and only from 127.0.0.1, are X-Forwarded-For / -Proto / -Host believed. The phone's real address (the last X-Forwarded-For
 *    entry, which the tunnel itself adds) is the lock-out key, so each phone has its own; the public host must be the owner's tunnel host,
 *    the request must have come in over https, and a browser Origin must be that same host. With tunnel mode off no such header is ever read.
 *  - Plain HTTP: on the shop's WiFi the traffic is not encrypted. Nothing leaves this computer unless the owner sets up a tunnel.
 */
export interface OwnerViewServerOptions {
  gateway: OwnerViewGateway;
  /** Current switches, read each time `sync` runs. */
  config: () => { enabled: boolean; tunnelHost?: string | null } & OwnerViewNetwork;
  /** Folder with the portal's built files (index.html and assets). Missing or empty: the built-in page is served. */
  portalDir?: string | (() => string | undefined);
  log?: (line: string) => void;
}

const MAX_BODY = 4 * 1024;
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8",
};
export const SECURITY: Record<string, string> = {
  "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
};
const STATUS: Record<string, number> = { DISABLED: 503, BAD_REQUEST: 400, RATE_LIMITED: 429, UNAUTHORIZED: 401, PAIRING_INVALID: 401 };
const OPS = new Set(["pair", "signIn", "signOut", "salesToday", "dayClose", "topItems", "lowStock"]);

export class OwnerViewServer {
  private server: Server | null = null;
  private listening: { host: string; port: number } | null = null;
  private busy: Promise<void> = Promise.resolve();
  private trouble: string | null = null;

  constructor(private readonly opts: OwnerViewServerOptions) {}

  /** Where it is listening now, or null. */
  address(): { host: string; port: number } | null {
    return this.listening;
  }

  /** Why the listener could not start the last time, in plain words, or null. */
  problem(): string | null {
    return this.trouble;
  }

  /** Make the listener match the settings: start, stop or move it. Calls are queued, so rapid changes are safe. */
  sync(): Promise<void> {
    this.busy = this.busy.then(() => this.apply()).catch((e: NodeJS.ErrnoException) => {
      this.opts.log?.(`Phone view: ${e.message}`);
      const port = this.opts.config().port;
      this.trouble = e.code === "EADDRINUSE" ? `Port ${port} is already used by another program. Choose a different port.`
        : e.code === "EACCES" ? `This computer does not allow using port ${port}. Choose a different port.`
        : e.code === "EADDRNOTAVAIL" ? "This computer's network address is not available right now. Check the network and try again."
        : "The phone view could not start. Try a different port.";
    });
    return this.busy;
  }

  close(): Promise<void> {
    this.busy = this.busy.then(() => this.stop());
    return this.busy;
  }

  private async apply(): Promise<void> {
    const c = this.opts.config();
    const host = c.lan ? "0.0.0.0" : "127.0.0.1";
    this.trouble = null;
    if (!c.enabled) return this.stop();
    if (this.listening && this.listening.host === host && this.listening.port === c.port) return;
    await this.stop();
    const server = createServer((req, res) => this.onRequest(req, res));
    server.headersTimeout = 10_000;
    server.requestTimeout = 15_000;
    server.keepAliveTimeout = 5_000;
    server.maxHeadersCount = 50;
    server.maxConnections = 50;
    await new Promise<void>((ok, fail) => {
      server.once("error", fail);
      server.listen(c.port, host, () => { server.off("error", fail); ok(); });
    });
    server.on("error", (e) => this.opts.log?.(`Phone view: ${e.message}`));
    this.server = server;
    this.listening = { host, port: (server.address() as { port: number }).port };
    this.opts.log?.(`Phone view listening on ${host}:${this.listening.port}`);
  }

  private stop(): Promise<void> {
    const s = this.server;
    this.server = null;
    this.listening = null;
    if (!s) return Promise.resolve();
    return new Promise((ok) => { s.close(() => ok()); s.closeAllConnections(); });
  }

  private send(res: ServerResponse, status: number, body: string | Buffer, type: string, extra: Record<string, string> = {}): void {
    res.writeHead(status, { ...SECURITY, "Content-Type": type, "Content-Length": Buffer.byteLength(body), ...extra });
    res.end(body);
  }
  private json(res: ServerResponse, status: number, value: unknown, extra: Record<string, string> = {}): void {
    this.send(res, status, JSON.stringify(value), "application/json; charset=utf-8", { "Cache-Control": "no-store", ...extra });
  }

  private onRequest(req: IncomingMessage, res: ServerResponse): void {
    try {
      // No CORS: a page on another site must not be able to talk to this server through the owner's browser.
      const via = this.viaTunnel(req);
      if (via === "wrong-host") return this.json(res, 421, { ok: false, code: "BAD_REQUEST", message: "Not allowed" });
      const origin = req.headers.origin;
      if (via) {
        if (via.proto !== "https") return this.json(res, 403, { ok: false, code: "BAD_REQUEST", message: "Use the https address" });
        if (origin !== undefined && !originIs(origin, via.host)) return this.json(res, 403, { ok: false, code: "BAD_REQUEST", message: "Not allowed" });
      } else if (origin !== undefined && !sameOrigin(origin, req.headers.host)) return this.json(res, 403, { ok: false, code: "BAD_REQUEST", message: "Not allowed" });
      if (req.method === "OPTIONS") return this.json(res, 405, { ok: false, code: "BAD_REQUEST", message: "Not allowed" }, { Allow: "GET, HEAD, POST" });
      const url = new URL(req.url ?? "/", "http://local");
      if (url.pathname.startsWith("/api/")) return this.api(req, res, url.pathname, via ? via.client : undefined);
      if (req.method !== "GET" && req.method !== "HEAD") return this.json(res, 405, { ok: false, code: "BAD_REQUEST", message: "Not allowed" }, { Allow: "GET, HEAD, POST" });
      return this.file(req, res, url.pathname);
    } catch {
      if (!res.headersSent) this.json(res, 500, { ok: false, code: "BAD_REQUEST", message: "That request could not be answered" });
    }
  }

  /**
   * Tunnel mode only. null: this is not a request through the tunnel (mode off, or it came from somewhere other than this computer), so no
   * forwarded header is read. "wrong-host": it came through the tunnel but for a name that is not the owner's. Otherwise the facts the
   * proxy reported: the public host, the scheme, and the phone's own address as the lock-out key.
   */
  private viaTunnel(req: IncomingMessage): { host: string; proto: string; client: string } | "wrong-host" | null {
    const tunnel = this.opts.config().tunnelHost;
    if (!tunnel || !isLoopback(req.socket.remoteAddress)) return null;
    const xff = first(req.headers["x-forwarded-for"], true);
    if (!xff) return null; // a proxy always says who is asking; without it this is someone on this computer talking directly
    const host = (first(req.headers["x-forwarded-host"]) ?? req.headers.host ?? "").toLowerCase();
    if (host !== tunnel) return "wrong-host";
    const proto = (first(req.headers["x-forwarded-proto"]) ?? "").toLowerCase();
    return { host, proto, client: `tunnel:${phoneKey(xff)}` };
  }

  private api(req: IncomingMessage, res: ServerResponse, path: string, clientKey?: string): void {
    const m = /^\/api\/owner\/([A-Za-z]+)$/.exec(path);
    if (!m || !OPS.has(m[1]!)) return this.json(res, 404, { ok: false, code: "BAD_REQUEST", message: "Unknown request" });
    if (req.method !== "POST") return this.json(res, 405, { ok: false, code: "BAD_REQUEST", message: "Use POST" }, { Allow: "POST" });
    if (!/^application\/json\b/i.test(req.headers["content-type"] ?? "")) return this.json(res, 415, { ok: false, code: "BAD_REQUEST", message: "Send JSON" });
    const op = m[1]!;
    const key = clientKey ?? req.socket.remoteAddress ?? "unknown";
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
      } catch {
        return this.json(res, 400, { ok: false, code: "BAD_REQUEST", message: "That request could not be read" });
      }
      const bearer = /^Bearer (\S+)$/.exec(req.headers.authorization ?? "");
      const request = { ...body, op, ...(bearer ? { session: bearer[1] } : {}) };
      const r = this.opts.gateway.handle(request as never, key);
      if (r.ok) return this.json(res, 200, r);
      this.json(res, STATUS[r.code] ?? 400, r, r.retryAfterSec ? { "Retry-After": String(Math.ceil(r.retryAfterSec)) } : {});
    });
    req.on("error", () => { if (!res.headersSent) this.json(res, 400, { ok: false, code: "BAD_REQUEST", message: "That request could not be read" }); });
  }

  private portalDir(): string | undefined {
    const d = typeof this.opts.portalDir === "function" ? this.opts.portalDir() : this.opts.portalDir;
    return d && existsSync(join(d, "index.html")) ? resolve(d) : undefined;
  }

  private file(req: IncomingMessage, res: ServerResponse, pathname: string): void {
    const head = req.method === "HEAD";
    const send = (status: number, body: string | Buffer, type: string, cache: string) => {
      if (head) { res.writeHead(status, { ...SECURITY, "Content-Type": type, "Content-Length": Buffer.byteLength(body), "Cache-Control": cache }); res.end(); return; }
      this.send(res, status, body, type, { "Cache-Control": cache });
    };
    let rel: string;
    try { rel = decodeURIComponent(pathname); } catch { return send(400, "Bad request", "text/plain; charset=utf-8", "no-store"); }
    if (rel.includes("\0") || rel.includes("\\")) return send(400, "Bad request", "text/plain; charset=utf-8", "no-store");
    if (rel === "/" || rel === "") rel = "/index.html";
    const dir = this.portalDir();
    if (dir) {
      const full = normalize(join(dir, rel));
      if (full === dir || !full.startsWith(dir + sep)) return send(404, "Not found", "text/plain; charset=utf-8", "no-store");
      const target = existsSync(full) && statSync(full).isFile() ? full : extname(rel) === "" ? join(dir, "index.html") : null; // single-page app: unknown paths get the page
      const type = target ? TYPES[extname(target).toLowerCase()] : undefined;
      if (!target || !type) return send(404, "Not found", "text/plain; charset=utf-8", "no-store");
      return send(200, readFileSync(target), type, target.endsWith("index.html") ? "no-cache" : "public, max-age=3600");
    }
    const f = fallbackPage[rel];
    if (!f) return send(404, "Not found", "text/plain; charset=utf-8", "no-store");
    return send(200, f.body, f.type, "no-cache");
  }
}

export function sameOrigin(origin: string, host: string | undefined): boolean {
  try { return host !== undefined && new URL(origin).host === host; } catch { return false; }
}

export const isLoopback = (a: string | undefined): boolean => a === "127.0.0.1" || a === "::1" || a === "::ffff:127.0.0.1";

/** The first (or, for X-Forwarded-For, the last: the one the tunnel itself wrote) comma-separated value of a header. */
export function first(v: string | string[] | undefined, last = false): string | undefined {
  const parts = (Array.isArray(v) ? v.join(",") : v ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  return parts.length ? parts[last ? parts.length - 1 : 0] : undefined;
}

/**
 * One key per phone: its address. A phone on IPv6 may change the end of its address all the time, so the key is the /64 the carrier gave
 * it. Anything that is not an address gets one shared key (so junk cannot make endless keys).
 */
export function phoneKey(addr: string): string {
  const a = addr.replace(/^::ffff:/i, "");
  const kind = isIP(a);
  if (kind === 4) return a;
  if (kind !== 6) return "unknown";
  const [head = "", tail = ""] = a.toLowerCase().split("::");
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const groups = a.includes("::") ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t] : h;
  return groups.slice(0, 4).map((g) => g.padStart(4, "0")).join(":") + "::/64";
}

export function originIs(origin: string, host: string): boolean {
  try { const u = new URL(origin); return u.protocol === "https:" && u.host === host; } catch { return false; }
}
