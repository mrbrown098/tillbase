import { randomBytes, randomInt, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import type { Db } from "./db.js";
import { AuditService } from "./audit.js";
import { DayCloseService, type DayCloseReport } from "./day-close.js";
import { InventoryService, type LowStockItem } from "./inventory.js";
import { ReportService } from "./reports.js";
import { SettingsService } from "./settings.js";
import { dayEndISO, dayStartISO, localDate } from "./dates.js";

/**
 * Owner phone view, release 1: a read-only window onto today's takings for the owner's phone.
 *
 * - OFF by default. Nothing is reachable until an owner turns it on in the app.
 * - Transport-neutral: this file knows nothing about HTTP, Bluetooth or a relay. A transport only has to carry
 *   one JSON request in (`OwnerViewGateway.handle`) and one JSON result out, and say who is asking (`clientKey`,
 *   for rate limiting). Whoever chooses the transport chooses how that happens; there is no cloud and no tracking here.
 * - Pairing: the owner makes a one-time code in the app (valid 5 minutes, burned after 5 wrong tries). The phone
 *   swaps it for a device credential, which it keeps. The database keeps only a salted scrypt hash of the secret.
 * - Sessions: the phone signs in with its credential and gets a short-lived session token (8 hours, memory only,
 *   gone when the app restarts or the device or the feature is switched off).
 * - Rate limits on every unauthenticated step, per client and overall. Every step is audited.
 * - Reads only: the gateway calls no method that writes anything except its own pairing, device and audit rows.
 *   It never returns customer names, staff PINs, cost or profit.
 */

const CODE_TTL_MS = 5 * 60_000;
const CODE_MAX_FAILS = 5;
const MAX_SESSIONS = 50;
const MAX_DEVICES = 10;
const DENIED_AUDIT_EVERY_MS = 60_000;

/** A slow, salted hash (scrypt) for the pairing code and the device secret, so a copy of the database cannot be used to guess them. */
const slow = (value: string, salt: string): string => scryptSync(value, salt, 32).toString("hex");
const same = (a: string, b: string): boolean => {
  const x = Buffer.from(a, "hex"), y = Buffer.from(b, "hex");
  return x.length === y.length && timingSafeEqual(x, y);
};
const DUMMY_SALT = "0".repeat(32);

/** The lock-out key the server gives a client that came through the owner's tunnel (see `viaTunnel` in electron/owner-view-server.ts). */
const TUNNEL_KEY_PREFIX = "tunnel:";
const isTunnelKey = (key: string): boolean => key.startsWith(TUNNEL_KEY_PREFIX);
/** How long a tunnel phone that signed in properly stays exempt from the tunnel's shared limit, and how many such phones are remembered. */
const KNOWN_PHONE_MS = 7 * 24 * 3_600_000;
const MAX_KNOWN_PHONES = 200;

/** Counts failures in a window and locks for a while once there are too many. */
class FailureLimiter {
  private readonly m = new Map<string, { fails: number; since: number; lockedUntil: number }>();
  constructor(private readonly now: () => number, private readonly max: number, private readonly windowMs: number, private readonly lockMs: number) {}
  /** Seconds to wait, or 0 when allowed. */
  wait(key: string): number {
    const e = this.m.get(key);
    return e ? Math.max(0, Math.ceil((e.lockedUntil - this.now()) / 1000)) : 0;
  }
  fail(key: string): void {
    const t = this.now();
    let e = this.m.get(key);
    if (!e || t - e.since > this.windowMs) e = { fails: 0, since: t, lockedUntil: 0 };
    e.fails++;
    if (e.fails >= this.max) { e.lockedUntil = t + this.lockMs; e.fails = 0; e.since = t; }
    this.m.set(key, e);
    if (this.m.size > 5_000) for (const [k, v] of this.m) if (v.lockedUntil < t && t - v.since > this.windowMs) this.m.delete(k);
  }
  ok(key: string): void { this.m.delete(key); }
}

export interface OwnerViewDevice { id: string; name: string; createdAt: string; lastUsedAt: string | null; revokedAt: string | null }
/** `lan` false: only this computer can connect (127.0.0.1, e.g. for a tunnel). true: other devices on the shop's network can too (0.0.0.0). */
export interface OwnerViewStatus {
  enabled: boolean;
  port: number;
  lan: boolean;
  devices: OwnerViewDevice[];
  /** Tunnel mode: the public host name, or null when it is off. */
  tunnelHost: string | null;
  sessionHours: number;
  idleMinutes: number;
  /** Whether the listener is really up. False while off, and also when it is on but could not start (see `problem`). Filled in by the app, not the database. */
  listening?: boolean;
  /** Why it could not start, in plain words (for example the port is already used by another program). */
  problem?: string | null;
  /** Addresses to type on the phone, for example `http://192.168.1.20:8787`. With the shop-network option off, only this computer's address. */
  urls?: string[];
}
export interface OwnerViewNetwork { port: number; lan: boolean }
/**
 * Optional tunnel mode (the owner's own Cloudflare Tunnel or Tailscale, see docs/owner-view.md). `host` is the public name the phone types
 * (for example `shop.example.com`); `null` means tunnel mode is off and no proxy header is ever believed. Sessions: how long a phone stays
 * signed in (`sessionHours`, 1 to 72) and how long it may sit unused (`idleMinutes`, 0 for never, else 5 to 1440). The phone signs in again by itself.
 */
export interface OwnerViewTunnel { host: string | null; sessionHours: number; idleMinutes: number }

/** The bare host name for tunnel mode: accepts what an owner may paste (`https://Shop.Example.com/`), refuses anything that is not a plain https host name. */
export function normalizeTunnelHost(input: string): string {
  let h = String(input ?? "").trim().toLowerCase();
  if (/^http:\/\//.test(h)) throw new Error("Use the https address of the tunnel, not http");
  h = h.replace(/^https:\/\//, "");
  while (h.endsWith("/")) h = h.slice(0, -1); // not a regular expression: a long run of slashes cannot make it slow
  if (!/^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(h)) throw new Error("Type only the tunnel's host name, for example shop.example.com");
  return h;
}

/** Management side: used by the app (owner only, in the handlers) and by the gateway for the credential checks. */
export class OwnerViewService {
  private readonly audit: AuditService;
  constructor(private readonly db: Db, private readonly now: () => number = Date.now) {
    this.audit = new AuditService(db, () => new Date(now()));
  }

  isEnabled(): boolean {
    return (this.db.prepare("SELECT enabled FROM owner_view_config WHERE id = 1").get() as { enabled: number }).enabled === 1;
  }
  setEnabled(enabled: boolean): void {
    this.db.prepare("UPDATE owner_view_config SET enabled = ?, updated_at = ? WHERE id = 1").run(enabled ? 1 : 0, new Date(this.now()).toISOString());
  }
  network(): OwnerViewNetwork {
    const r = this.db.prepare("SELECT port, lan FROM owner_view_config WHERE id = 1").get() as { port: number; lan: number };
    return { port: r.port, lan: r.lan === 1 };
  }
  setNetwork(n: OwnerViewNetwork): OwnerViewNetwork {
    if (!Number.isInteger(n.port) || n.port < 1024 || n.port > 65535) throw new Error("The port must be a whole number from 1024 to 65535");
    this.db.prepare("UPDATE owner_view_config SET port = ?, lan = ?, updated_at = ? WHERE id = 1").run(n.port, n.lan === true ? 1 : 0, new Date(this.now()).toISOString());
    return this.network();
  }
  tunnel(): OwnerViewTunnel {
    const r = this.db.prepare("SELECT tunnel_host, session_hours, idle_minutes FROM owner_view_config WHERE id = 1").get() as { tunnel_host: string | null; session_hours: number; idle_minutes: number };
    return { host: r.tunnel_host, sessionHours: r.session_hours, idleMinutes: r.idle_minutes };
  }
  setTunnel(t: { host: string | null; sessionHours: number; idleMinutes: number }): OwnerViewTunnel {
    const host = t.host === null || String(t.host).trim() === "" ? null : normalizeTunnelHost(t.host);
    if (!Number.isInteger(t.sessionHours) || t.sessionHours < 1 || t.sessionHours > 72) throw new Error("A phone can stay signed in for 1 to 72 hours");
    if (!Number.isInteger(t.idleMinutes) || (t.idleMinutes !== 0 && (t.idleMinutes < 5 || t.idleMinutes > 1440))) throw new Error("Sign out an unused phone after 5 to 1440 minutes, or 0 for never");
    this.db.prepare("UPDATE owner_view_config SET tunnel_host = ?, session_hours = ?, idle_minutes = ?, updated_at = ? WHERE id = 1").run(host, t.sessionHours, t.idleMinutes, new Date(this.now()).toISOString());
    return this.tunnel();
  }
  status(): OwnerViewStatus {
    const t = this.tunnel();
    return { enabled: this.isEnabled(), ...this.network(), devices: this.devices(), tunnelHost: t.host, sessionHours: t.sessionHours, idleMinutes: t.idleMinutes };
  }
  devices(): OwnerViewDevice[] {
    return (this.db.prepare("SELECT id, name, created_at, last_used_at, revoked_at FROM owner_view_devices ORDER BY created_at DESC").all() as { id: string; name: string; created_at: string; last_used_at: string | null; revoked_at: string | null }[])
      .map((r) => ({ id: r.id, name: r.name, createdAt: r.created_at, lastUsedAt: r.last_used_at, revokedAt: r.revoked_at }));
  }
  revoke(deviceId: string): OwnerViewDevice {
    const d = this.devices().find((x) => x.id === deviceId);
    if (!d) throw new Error("Phone not found");
    this.db.prepare("UPDATE owner_view_devices SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?").run(new Date(this.now()).toISOString(), deviceId);
    return { ...d, revokedAt: d.revokedAt ?? new Date(this.now()).toISOString() };
  }

  /** A one-time code the owner types on the phone. Only its hash is kept; any earlier unused code stops working. */
  createPairing(ownerId: string): { code: string; expiresAt: string } {
    if (!this.isEnabled()) throw new Error("Switch the phone view on first");
    if (this.devices().filter((d) => !d.revokedAt).length >= MAX_DEVICES) throw new Error(`At most ${MAX_DEVICES} phones can be paired. Remove one first`);
    const n = randomInt(0, 1_000_000_000); // uniform, no modulo bias
    const digits = String(n).padStart(9, "0");
    const code = `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`;
    const expires = new Date(this.now() + CODE_TTL_MS).toISOString();
    this.db.prepare("DELETE FROM owner_view_pairings WHERE used_at IS NULL").run();
    const salt = randomBytes(16).toString("hex");
    this.db.prepare("INSERT INTO owner_view_pairings (id, code_salt, code_hash, created_by, expires_at) VALUES (?, ?, ?, ?, ?)").run(randomUUID(), salt, slow(digits, salt), ownerId, expires);
    return { code, expiresAt: expires };
  }

  /** Swap a valid code for a device credential. Returns null for any bad, used, expired or burned code (no detail). */
  pair(code: string, deviceName: string): { deviceId: string; deviceToken: string; createdBy: string } | null {
    const digits = String(code).replace(/\D/g, "");
    const row = this.db.prepare("SELECT id, code_salt, code_hash, created_by, expires_at, fails FROM owner_view_pairings WHERE used_at IS NULL ORDER BY expires_at DESC LIMIT 1").get() as
      | { id: string; code_salt: string; code_hash: string; created_by: string; expires_at: string; fails: number } | undefined;
    if (!row || Date.parse(row.expires_at) < this.now() || row.fails >= CODE_MAX_FAILS) return null;
    if (digits.length !== 9 || !same(slow(digits, row.code_salt), row.code_hash)) {
      this.db.prepare("UPDATE owner_view_pairings SET fails = fails + 1 WHERE id = ?").run(row.id);
      return null;
    }
    const secret = randomBytes(32).toString("base64url");
    const salt = randomBytes(16).toString("hex");
    const id = randomUUID();
    const at = new Date(this.now()).toISOString();
    this.db.transaction(() => {
      this.db.prepare("UPDATE owner_view_pairings SET used_at = ? WHERE id = ?").run(at, row.id);
      this.db.prepare("INSERT INTO owner_view_devices (id, name, secret_salt, secret_hash, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(id, deviceName.trim().slice(0, 60) || "Phone", salt, slow(secret, salt), row.created_by, at);
    })();
    return { deviceId: id, deviceToken: `tbov1.${id}.${secret}`, createdBy: row.created_by };
  }

  /** The device behind a credential, if it is genuine and not removed. Marks it as used. */
  checkDevice(token: string): OwnerViewDevice | null {
    const m = /^tbov1\.([0-9a-f-]{36})\.([A-Za-z0-9_-]{20,64})$/.exec(String(token));
    const row = m ? (this.db.prepare("SELECT id, name, secret_salt, secret_hash, created_at, last_used_at, revoked_at FROM owner_view_devices WHERE id = ?").get(m[1]) as
      { id: string; name: string; secret_salt: string; secret_hash: string; created_at: string; last_used_at: string | null; revoked_at: string | null } | undefined) : undefined;
    if (!m) return null; // not even the right shape: nothing to compare
    // A well-formed token always costs one hash, so a wrong id and a wrong secret take the same time.
    const ok = same(slow(m[2]!, row?.secret_salt ?? DUMMY_SALT), row?.secret_hash ?? slow("x", DUMMY_SALT));
    if (!row || !ok || row.revoked_at) return null;
    const at = new Date(this.now()).toISOString();
    this.db.prepare("UPDATE owner_view_devices SET last_used_at = ? WHERE id = ?").run(at, row.id);
    return { id: row.id, name: row.name, createdAt: row.created_at, lastUsedAt: at, revokedAt: null };
  }
  deviceActive(id: string): boolean {
    return (this.db.prepare("SELECT 1 FROM owner_view_devices WHERE id = ? AND revoked_at IS NULL").get(id)) !== undefined;
  }
  creatorName(userId: string): string | null {
    return (this.db.prepare("SELECT name FROM users WHERE id = ?").get(userId) as { name: string } | undefined)?.name ?? null;
  }
}

export type OwnerViewRequest =
  | { op: "pair"; code: string; deviceName?: string }
  | { op: "signIn"; deviceToken: string }
  | { op: "signOut"; session: string }
  | { op: "salesToday"; session: string }
  | { op: "dayClose"; session: string; date?: string }
  | { op: "topItems"; session: string; date?: string; limit?: number }
  | { op: "lowStock"; session: string };

export type OwnerViewErrorCode = "DISABLED" | "BAD_REQUEST" | "RATE_LIMITED" | "UNAUTHORIZED" | "PAIRING_INVALID";
export type OwnerViewResult<T = unknown> = { ok: true; data: T } | { ok: false; code: OwnerViewErrorCode; message: string; retryAfterSec?: number };

export interface SalesTodayView {
  /** The shop's currency code from settings (for example "USD"), so the phone can label amounts. Amounts stay in minor units. */
  currency: string;
  date: string;
  asOf: string;
  salesCount: number;
  billedMinor: number;
  refundCount: number;
  refundedMinor: number;
  voidCount: number;
  netTakingsMinor: number;
  receivedByMethod: DayCloseReport["receivedByMethod"];
}
export interface DayCloseView {
  currency: string;
  date: string;
  salesCount: number;
  billedMinor: number;
  discountsMinor: number;
  taxMinor: number;
  refundedMinor: number;
  voidedMinor: number;
  netTakingsMinor: number;
  receivedByMethod: DayCloseReport["receivedByMethod"];
  cash: DayCloseReport["cash"];
  shifts: Pick<DayCloseReport["shifts"][number], "userName" | "status" | "openedAt" | "closedAt" | "openingCashMinor" | "expectedCashMinor" | "countedCashMinor" | "varianceMinor">[];
  warnings: string[];
}
export interface TopItemsView { currency: string; date: string; items: { name: string; qty: number; totalMinor: number }[] }

/** The one entry point a transport calls. Never throws: every outcome is a result. */
export class OwnerViewGateway {
  private readonly svc: OwnerViewService;
  private readonly audit: AuditService;
  private readonly sessions = new Map<string, { deviceId: string; deviceName: string; expiresAt: number; lastSeen: number }>();
  private readonly perClient: FailureLimiter;
  private readonly overall: FailureLimiter;
  /** The shared limit for traffic that came through the tunnel (keys that start with "tunnel:"). Kept apart so strangers on the internet cannot pause phones on the shop's WiFi. */
  private readonly tunnelOverall: FailureLimiter;
  /** Tunnel phones (by their lock-out key) that paired or signed in properly lately. Memory only: it starts empty when the app starts. */
  private readonly knownTunnelPhones = new Map<string, number>();
  private readonly lastDeniedNote = new Map<string, number>();

  constructor(private readonly db: Db, private readonly now: () => number = Date.now) {
    this.svc = new OwnerViewService(db, now);
    this.audit = new AuditService(db, () => new Date(now()));
    this.perClient = new FailureLimiter(now, 5, 15 * 60_000, 15 * 60_000);
    this.overall = new FailureLimiter(now, 30, 15 * 60_000, 5 * 60_000);
    this.tunnelOverall = new FailureLimiter(now, 30, 15 * 60_000, 5 * 60_000);
  }

  /** How many phones are signed in right now. */
  get sessionCount(): number { return this.sessions.size; }
  /** Called when the owner switches the feature off or removes a phone: forget every session (or one phone's). */
  dropSessions(deviceId?: string): void {
    for (const [k, v] of this.sessions) if (!deviceId || v.deviceId === deviceId) this.sessions.delete(k);
  }

  handle(req: OwnerViewRequest, clientKey: string): OwnerViewResult {
    const key = String(clientKey || "unknown").slice(0, 100);
    try {
      if (!req || typeof req !== "object" || typeof (req as { op?: unknown }).op !== "string") return bad("BAD_REQUEST", "Not a valid request");
      if (!this.svc.isEnabled()) { this.dropSessions(); return bad("DISABLED", "The phone view is switched off"); }
      switch (req.op) {
        case "pair": return this.pair(req, key);
        case "signIn": return this.signIn(req, key);
        case "signOut": this.sessions.delete(String(req.session)); return { ok: true, data: {} };
        case "salesToday": case "dayClose": case "topItems": case "lowStock": return this.read(req, key);
        default: return bad("BAD_REQUEST", "Unknown request");
      }
    } catch {
      return bad("BAD_REQUEST", "That request could not be answered");
    }
  }

  private limited(key: string): OwnerViewResult | null {
    // Shop-WiFi and tunnel traffic have a shared limit each, so trouble on one never pauses the other. A phone that signed in properly
    // through the tunnel lately is not held back by the tunnel's shared limit (its own limit above still applies), so someone guessing
    // from elsewhere cannot stop the owner's phone from signing in again; only a brand-new phone has to wait.
    const shared = isTunnelKey(key) ? (this.isKnownTunnelPhone(key) ? 0 : this.tunnelOverall.wait("all")) : this.overall.wait("all");
    const w = Math.max(this.perClient.wait(key), shared);
    return w > 0 ? { ok: false, code: "RATE_LIMITED", message: `Too many tries. Wait ${w} seconds`, retryAfterSec: w } : null;
  }
  private isKnownTunnelPhone(key: string): boolean {
    const at = this.knownTunnelPhones.get(key);
    return at !== undefined && this.now() - at < KNOWN_PHONE_MS;
  }
  /** A pairing or sign-in with a real code or token worked from this client. */
  private succeeded(key: string): void {
    this.perClient.ok(key);
    if (!isTunnelKey(key)) return;
    this.knownTunnelPhones.delete(key); // re-add at the end so the oldest is the first to go
    this.knownTunnelPhones.set(key, this.now());
    if (this.knownTunnelPhones.size > MAX_KNOWN_PHONES) this.knownTunnelPhones.delete(this.knownTunnelPhones.keys().next().value as string);
  }
  private failed(key: string, action: string, why: string): void {
    this.perClient.fail(key);
    (isTunnelKey(key) ? this.tunnelOverall : this.overall).fail("all");
    // One audit line a minute per client, so someone guessing cannot fill the log.
    const t = this.now();
    if (t - (this.lastDeniedNote.get(key) ?? 0) >= DENIED_AUDIT_EVERY_MS) {
      this.lastDeniedNote.set(key, t);
      this.audit.record({ action: "ownerview.denied", entity: "owner_view", summary: `Phone view refused (${action}): ${why}`, detail: { client: key } });
    }
    if (this.lastDeniedNote.size > 1_000) this.lastDeniedNote.clear();
  }

  private pair(req: Extract<OwnerViewRequest, { op: "pair" }>, key: string): OwnerViewResult {
    const lim = this.limited(key);
    if (lim) return lim;
    const r = this.svc.pair(String(req.code ?? ""), String(req.deviceName ?? "Phone"));
    if (!r) { this.failed(key, "pair", "wrong, used or expired code"); return bad("PAIRING_INVALID", "That code did not work. Make a new one in the app"); }
    this.succeeded(key);
    this.audit.record({ action: "ownerview.pair", entity: "owner_view", entityId: r.deviceId, summary: `Phone paired: ${String(req.deviceName ?? "Phone").slice(0, 60)}`, userId: r.createdBy, userName: this.svc.creatorName(r.createdBy) });
    return { ok: true, data: { deviceToken: r.deviceToken } };
  }

  private signIn(req: Extract<OwnerViewRequest, { op: "signIn" }>, key: string): OwnerViewResult {
    const lim = this.limited(key);
    if (lim) return lim;
    const d = this.svc.checkDevice(String(req.deviceToken ?? ""));
    if (!d) { this.failed(key, "signIn", "unknown or removed phone"); return bad("UNAUTHORIZED", "This phone is not paired"); }
    this.succeeded(key);
    if (this.sessions.size >= MAX_SESSIONS) this.sweep(true);
    const token = `tbos.${randomBytes(32).toString("base64url")}`;
    const expiresAt = this.now() + this.svc.tunnel().sessionHours * 3_600_000;
    this.sessions.set(token, { deviceId: d.id, deviceName: d.name, expiresAt, lastSeen: this.now() });
    this.audit.record({ action: "ownerview.signin", entity: "owner_view", entityId: d.id, summary: `Phone signed in: ${d.name}`, userName: `Phone: ${d.name}` });
    return { ok: true, data: { session: token, expiresAt: new Date(expiresAt).toISOString() } };
  }

  /** A session is over when its time is up or, if the owner set an idle limit, when it sat unused for that long. */
  private over(s: { expiresAt: number; lastSeen: number }, t: number): boolean {
    const idle = this.svc.tunnel().idleMinutes;
    return s.expiresAt <= t || (idle > 0 && t - s.lastSeen > idle * 60_000);
  }

  private sweep(force = false): void {
    const t = this.now();
    for (const [k, v] of this.sessions) if (this.over(v, t)) this.sessions.delete(k);
    if (force && this.sessions.size >= MAX_SESSIONS) { const oldest = [...this.sessions.entries()].sort((a, b) => a[1].expiresAt - b[1].expiresAt)[0]; if (oldest) this.sessions.delete(oldest[0]); }
  }

  private read(req: Exclude<OwnerViewRequest, { op: "pair" | "signIn" | "signOut" }>, key: string): OwnerViewResult {
    const lim = this.limited(key);
    if (lim) return lim;
    const sessionKey = String((req as { session?: unknown }).session ?? "");
    const held = this.sessions.get(sessionKey);
    // A phone whose session simply ran out is not a wrong guess: it signs in again without counting against it.
    if (held && this.over(held, this.now())) { this.sessions.delete(sessionKey); return bad("UNAUTHORIZED", "Sign in again"); }
    this.sweep();
    const s = this.sessions.get(sessionKey);
    if (s) s.lastSeen = this.now();
    if (!s || !this.svc.deviceActive(s.deviceId)) {
      if (s) this.sessions.delete(String((req as { session: string }).session));
      this.failed(key, req.op, "no valid session");
      return bad("UNAUTHORIZED", "Sign in again");
    }
    const at = new Date(this.now());
    const today = localDate(at);
    const date = "date" in req && req.date !== undefined ? String(req.date) : today;
    let data: unknown;
    let what: string;
    switch (req.op) {
      case "salesToday": data = this.salesToday(at); what = "today's sales"; break;
      case "dayClose": data = this.dayClose(date); what = `the day close for ${date}`; break;
      case "topItems": data = this.topItems(date, req.limit); what = `top items for ${date}`; break;
      default: data = this.lowStock(); what = "low stock";
    }
    this.audit.record({ action: "ownerview.read", entity: "owner_view", entityId: s.deviceId, summary: `Phone viewed ${what}`, userName: `Phone: ${s.deviceName}` });
    return { ok: true, data };
  }

  private currency(): string { return new SettingsService(this.db).get().currency; }

  salesToday(at: Date): SalesTodayView {
    const date = localDate(at);
    const r = new DayCloseService(this.db).report(date);
    return {
      currency: this.currency(), date, asOf: at.toISOString(), salesCount: r.salesCount, billedMinor: r.billedMinor, refundCount: r.refundCount, refundedMinor: r.refundedMinor,
      voidCount: r.voidCount, netTakingsMinor: r.netTakingsMinor, receivedByMethod: r.receivedByMethod,
    };
  }
  dayClose(date: string): DayCloseView {
    const r = new DayCloseService(this.db).report(date); // validates the date; no profit asked for
    return {
      currency: this.currency(), date: r.date, salesCount: r.salesCount, billedMinor: r.billedMinor, discountsMinor: r.discountsMinor, taxMinor: r.taxMinor, refundedMinor: r.refundedMinor,
      voidedMinor: r.voidedMinor, netTakingsMinor: r.netTakingsMinor, receivedByMethod: r.receivedByMethod, cash: r.cash, warnings: r.warnings,
      shifts: r.shifts.map((x) => ({ userName: x.userName, status: x.status, openedAt: x.openedAt, closedAt: x.closedAt, openingCashMinor: x.openingCashMinor, expectedCashMinor: x.expectedCashMinor, countedCashMinor: x.countedCashMinor, varianceMinor: x.varianceMinor })),
    };
  }
  topItems(date: string, limit = 10): TopItemsView {
    const n = Math.min(50, Math.max(1, Math.floor(Number(limit)) || 10));
    return { currency: this.currency(), date, items: new ReportService(this.db).salesSummary(dayStartISO(date), dayEndISO(date), n).topProducts };
  }
  lowStock(): { items: LowStockItem[] } {
    return { items: new InventoryService(this.db).lowStock().slice(0, 200) };
  }
}

const bad = (code: OwnerViewErrorCode, message: string): OwnerViewResult => ({ ok: false, code, message });
