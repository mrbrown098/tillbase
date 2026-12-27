import { randomBytes } from "node:crypto";
import type { Db } from "./db.js";
import { AuditService } from "./audit.js";
import { FailureLimiter } from "./device-auth.js";
import { KitchenFeed, type KitchenBoard } from "./kitchen-feed.js";
import { kitchenStatuses, type KitchenStatus } from "./orders.js";
import { StationService, stationAllows, type Station, type StationListKind } from "./stations.js";

/**
 * What a station talks to (ADR 0001). A transport (HTTP in the desktop app) calls `handle` and gets a result; nothing here throws.
 *
 *   pair     { code }                     -> { token, station }       (the one-time code from the app; only this step needs no credentials)
 *   connect  { token }                    -> { session, station, ... } (swaps the station token for a short session, so polling is cheap)
 *   me       { session }                  -> { station }
 *   board    { session }                  -> KitchenBoard             (kitchen and bar stations; counters can see it too)
 *   changes  { session, since }           -> { cursor, changed }
 *   setStatus{ session, orderId, status } -> { token, from, to }        (every line this station can see)
 *   itemStatus{ session, orderId, itemIds, status } -> { token, from, to } (chosen lines only)
 *   bump     { session, orderId }         -> { token, from, to }       (served: the ticket leaves this screen)
 *   recent   { session }                  -> KitchenBoard              (tickets this screen bumped lately)
 *   recall   { session, orderId }         -> { token, from, to }       (a bumped ticket comes back as ready)
 *
 * A removed station, or one paired again, is cut off on its next request. The station's kind decides what it may do; a station with
 * nobody signed in is a kitchen or bar screen only. Counter and office stations can connect and say who they are, but the rest of
 * their API (selling, reports) is not part of this gateway yet (ADR phase S5).
 */

export type StationRequest =
  | { op: "pair"; code: string }
  | { op: "connect"; token: string }
  | { op: "me"; session: string }
  | { op: "board"; session: string }
  | { op: "changes"; session: string; since: number }
  | { op: "setStatus"; session: string; orderId: string; status: KitchenStatus }
  | { op: "itemStatus"; session: string; orderId: string; itemIds: string[]; status: KitchenStatus }
  | { op: "bump"; session: string; orderId: string }
  | { op: "recent"; session: string }
  | { op: "recall"; session: string; orderId: string };

export type StationErrorCode = "DISABLED" | "BAD_REQUEST" | "RATE_LIMITED" | "UNAUTHORIZED" | "PAIRING_INVALID" | "FORBIDDEN";
export type StationResult = { ok: true; data: unknown } | { ok: false; code: StationErrorCode; message: string; retryAfterSec?: number };
const bad = (code: StationErrorCode, message: string): StationResult => ({ ok: false, code, message });

const MAX_SESSIONS = 100;
const SESSION_MS = 12 * 3_600_000;
const DENIED_AUDIT_EVERY_MS = 60_000;
/** The API version a station can ask about, so a station from a different release can say so. */
export const STATION_API_VERSION = 1;

interface Held { stationId: string; stamp: string | null; expiresAt: number }

export class StationGateway {
  private readonly svc: StationService;
  private readonly feed: KitchenFeed;
  private readonly audit: AuditService;
  private readonly sessions = new Map<string, Held>();
  private readonly perClient: FailureLimiter;
  private readonly overall: FailureLimiter;
  private readonly lastDeniedNote = new Map<string, number>();

  constructor(private readonly db: Db, private readonly now: () => number = Date.now) {
    this.svc = new StationService(db, now);
    this.feed = new KitchenFeed(db, () => new Date(now()));
    this.audit = new AuditService(db, () => new Date(now()));
    this.perClient = new FailureLimiter(now, 5, 15 * 60_000, 15 * 60_000);
    this.overall = new FailureLimiter(now, 30, 15 * 60_000, 5 * 60_000);
  }

  get sessionCount(): number { return this.sessions.size; }

  /** The station behind a session if it is still valid, for a transport that needs to check without making a request (a live stream). */
  sessionStation(session: string): Station | null {
    const held = this.sessions.get(session);
    if (!held || held.expiresAt <= this.now()) { this.sessions.delete(session); return null; }
    const st = this.live(held);
    if (!st) this.sessions.delete(session);
    return st;
  }

  /** Current value of the change counter, for a live stream. */
  cursor(): number { return this.feed.cursor(); }

  handle(req: StationRequest, clientKey: string): StationResult {
    const key = String(clientKey || "unknown").slice(0, 100);
    try {
      if (!req || typeof req !== "object" || typeof (req as { op?: unknown }).op !== "string") return bad("BAD_REQUEST", "Not a valid request");
      if (!this.svc.config().enabled) { this.sessions.clear(); return bad("DISABLED", "Stations are switched off on the shop computer"); }
      switch (req.op) {
        case "pair": return this.pair(req, key);
        case "connect": return this.connect(req, key);
        case "me": case "board": case "changes": case "setStatus": case "itemStatus": case "bump": case "recent": case "recall": return this.use(req, key);
        default: return bad("BAD_REQUEST", "Unknown request");
      }
    } catch {
      return bad("BAD_REQUEST", "That request could not be answered");
    }
  }

  private group = (key: string): "tunnel" | "direct" => (key.startsWith("tunnel:") ? "tunnel" : "direct");
  private limited(key: string): StationResult | null {
    const w = Math.max(this.perClient.wait(key), this.overall.wait(this.group(key)));
    return w > 0 ? { ok: false, code: "RATE_LIMITED", message: `Too many tries. Wait ${w} seconds`, retryAfterSec: w } : null;
  }
  private failed(key: string, action: string, why: string): void {
    this.perClient.fail(key);
    this.overall.fail(this.group(key));
    const t = this.now();
    if (t - (this.lastDeniedNote.get(key) ?? 0) >= DENIED_AUDIT_EVERY_MS) {
      this.lastDeniedNote.set(key, t);
      this.audit.record({ action: "station.denied", entity: "station", summary: `Station request refused (${action}): ${why}`, detail: { client: key } });
    }
    if (this.lastDeniedNote.size > 1_000) this.lastDeniedNote.clear();
  }

  private pair(req: Extract<StationRequest, { op: "pair" }>, key: string): StationResult {
    const lim = this.limited(key);
    if (lim) return lim;
    const r = this.svc.pair(String(req.code ?? ""));
    if (!r) { this.failed(key, "pair", "wrong, used or expired code"); return bad("PAIRING_INVALID", "That code did not work. Make a new one on the shop computer"); }
    this.perClient.ok(key);
    for (const [k, v] of this.sessions) if (v.stationId === r.station.id) this.sessions.delete(k); // a station paired again drops its old sessions
    this.audit.record({ action: "station.pair", entity: "station", entityId: r.station.id, summary: `Station paired: ${r.station.name} (${r.station.kind})`, userId: r.createdBy, userName: `Station: ${r.station.name}` });
    return { ok: true, data: { token: r.token, station: r.station, apiVersion: STATION_API_VERSION } };
  }

  private connect(req: Extract<StationRequest, { op: "connect" }>, key: string): StationResult {
    const lim = this.limited(key);
    if (lim) return lim;
    const st = this.svc.checkToken(String(req.token ?? ""));
    if (!st) { this.failed(key, "connect", "unknown or removed station"); return bad("UNAUTHORIZED", "This screen is not paired any more. Pair it again"); }
    this.perClient.ok(key);
    if (this.sessions.size >= MAX_SESSIONS) this.sweep(true);
    const session = `tbss.${randomBytes(32).toString("base64url")}`;
    const expiresAt = this.now() + SESSION_MS;
    this.sessions.set(session, { stationId: st.id, stamp: this.svc.stamp(st.id), expiresAt });
    return { ok: true, data: { session, expiresAt: new Date(expiresAt).toISOString(), station: st, apiVersion: STATION_API_VERSION } };
  }

  /** The station of a held session, if it still exists and has not been paired again since. Cheap: no hashing. */
  private live(h: Held): Station | null {
    const st = this.svc.get(h.stationId);
    return st && st.status === "paired" && this.svc.stamp(st.id) === h.stamp ? st : null;
  }

  private sweep(force = false): void {
    const t = this.now();
    for (const [k, v] of this.sessions) if (v.expiresAt <= t) this.sessions.delete(k);
    if (force && this.sessions.size >= MAX_SESSIONS) { const o = [...this.sessions.entries()].sort((a, b) => a[1].expiresAt - b[1].expiresAt)[0]; if (o) this.sessions.delete(o[0]); }
  }

  private use(req: Exclude<StationRequest, { op: "pair" | "connect" }>, key: string): StationResult {
    const lim = this.limited(key);
    if (lim) return lim;
    const sessionKey = String(req.session ?? "");
    const held = this.sessions.get(sessionKey);
    if (held && held.expiresAt <= this.now()) { this.sessions.delete(sessionKey); return bad("UNAUTHORIZED", "Connect again"); } // running out is not a wrong guess
    const st = held ? this.live(held) : null;
    if (!held || !st) {
      if (held) this.sessions.delete(sessionKey);
      this.failed(key, req.op, "no valid session");
      return bad("UNAUTHORIZED", "This screen is not paired any more. Pair it again");
    }
    if (req.op === "me") return { ok: true, data: { station: st, apiVersion: STATION_API_VERSION } };
    // A device with nobody signed in. Counters and offices need a person, and that part is not in this gateway yet.
    if (!stationAllows(st.kind, null, "kitchen.view")) return bad("FORBIDDEN", "This kind of station cannot use the kitchen screen");
    if (req.op === "board") return { ok: true, data: this.feed.board(st.id) satisfies KitchenBoard };
    if (req.op === "recent") return { ok: true, data: this.feed.recent(st.id) satisfies KitchenBoard };
    if (req.op === "changes") {
      const since = Number(req.since);
      if (!Number.isInteger(since) || since < 0) return bad("BAD_REQUEST", "Send the cursor you last had");
      const cursor = this.feed.cursor();
      return { ok: true, data: { cursor, changed: cursor !== since } };
    }
    // Everything below changes an order.
    if (!stationAllows(st.kind, null, "kitchen.update")) return bad("FORBIDDEN", "This station cannot change orders");
    const orderId = String(req.orderId ?? "");
    let act: (() => { token: number; from: KitchenStatus | null; to: KitchenStatus }) | null = null;
    let label = "kitchen.status";
    if (req.op === "setStatus") {
      const status = String(req.status) as KitchenStatus;
      if (!kitchenStatuses.includes(status)) return bad("BAD_REQUEST", "Unknown status. Use new, preparing, ready or served");
      act = () => this.feed.setStatus(st.id, orderId, status);
    } else if (req.op === "itemStatus") {
      const status = String(req.status) as KitchenStatus;
      if (!kitchenStatuses.includes(status)) return bad("BAD_REQUEST", "Unknown status. Use new, preparing, ready or served");
      if (!Array.isArray(req.itemIds) || req.itemIds.length === 0 || req.itemIds.length > 200) return bad("BAD_REQUEST", "Choose the items to change");
      const ids = req.itemIds.map(String);
      act = () => this.feed.setItemStatus(st.id, orderId, ids, status);
    } else if (req.op === "bump") {
      label = "kitchen.bump";
      act = () => this.feed.bump(st.id, orderId);
    } else if (req.op === "recall") {
      label = "kitchen.recall";
      act = () => this.feed.recall(st.id, orderId);
    }
    if (!act) return bad("BAD_REQUEST", "Unknown request");
    try {
      const r = this.db.transaction(() => {
        const out = act!();
        if (out.from !== out.to) {
          this.audit.record({ action: label, entity: "order", entityId: orderId, summary: `Order ${out.token}: ${out.from ?? "new"} to ${out.to}`, userName: `Station: ${st.name}`, detail: { station: st.id } });
        }
        return out;
      })();
      return { ok: true, data: r };
    } catch (e) {
      return bad("BAD_REQUEST", e instanceof Error && e.message ? e.message : "That could not be done");
    }
  }
}

export type { StationListKind };
