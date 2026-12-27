import { FailureLimiter, type Station, type StationGateway, type UserService } from "@tillbase/core";
import { stationApiSurface, type PosResult, type TillbaseApi } from "../shared/api.js";

/**
 * The shop API for counter and office stations (ADR 0002). One handler set per station session, so each connection has its own signed-in
 * person; the station's ceiling is applied inside the handlers (`hooks.station`), and this class adds what only a network needs:
 * the surface allow-list, a request rate limit, idempotent request ids, idle sign-out, and a limit on wrong PINs per station.
 */
export interface StationPosOptions {
  gateway: StationGateway;
  /** A fresh handler set for one station. Gets the shared account service so PIN lock-outs are shared. */
  makeHandlers: (station: Pick<Station, "id" | "name" | "kind">) => TillbaseApi;
  now?: () => number;
}

const IDLE_MS = 15 * 60_000;
const CACHE_MS = 10 * 60_000;
const CACHE_MAX = 200;
const RATE_PER_SEC = 20;
const BURST = 60;
const SWEEP_MS = 60_000;
export const MAX_POS_BODY = 1024 * 1024;

interface Entry {
  api: TillbaseApi;
  stationId: string;
  stamp: number;
  lastUsed: number;
  tokens: number;
  refilled: number;
  answers: Map<string, { at: number; result: Promise<PosResult> }>;
}

const SURFACE = new Set<string>(stationApiSurface);

export class StationPosHub {
  private readonly entries = new Map<string, Entry>();
  private readonly now: () => number;
  private readonly pins: FailureLimiter;
  private lastSweep = 0;

  constructor(private readonly opts: StationPosOptions) {
    this.now = opts.now ?? Date.now;
    // Wrong PINs from one station: a shop makes typing mistakes, so this is generous, but it stops one device trying account after account.
    this.pins = new FailureLimiter(this.now, 12, 15 * 60_000, 5 * 60_000);
  }

  get size(): number { return this.entries.size; }

  async call(session: string, method: string, body: { args?: unknown; requestId?: unknown }, clientKey: string): Promise<PosResult> {
    const t = this.now();
    this.sweep(t);
    // The gateway proves the session and counts wrong ones against the same lock-outs as every other station request.
    const me = this.opts.gateway.handle({ op: "me", session }, clientKey);
    if (!me.ok) {
      const code = me.code === "RATE_LIMITED" || me.code === "DISABLED" ? me.code : "UNAUTHORIZED";
      return { ok: false, code, message: me.message, ...(me.retryAfterSec ? { retryAfterSec: me.retryAfterSec } : {}) };
    }
    const station = (me.data as { station: Station }).station;
    if (station.kind !== "counter" && station.kind !== "office") return { ok: false, code: "FORBIDDEN", message: "This kind of station cannot use the shop screens" };
    if (!SURFACE.has(method)) return { ok: false, code: "NOT_AVAILABLE", message: "That is not available on a station" };
    const args = body.args === undefined ? [] : body.args;
    if (!Array.isArray(args) || args.length > 8) return { ok: false, code: "BAD_REQUEST", message: "Send the arguments as a list" };
    const requestId = body.requestId === undefined ? null : String(body.requestId);
    if (requestId !== null && !/^[A-Za-z0-9_-]{8,64}$/.test(requestId)) return { ok: false, code: "BAD_REQUEST", message: "Bad request id" };

    let e = this.entries.get(session);
    if (e && e.stationId !== station.id) { this.entries.delete(session); e = undefined; }
    if (!e) {
      e = { api: this.opts.makeHandlers(station), stationId: station.id, stamp: t, lastUsed: t, tokens: BURST, refilled: t, answers: new Map() };
      this.entries.set(session, e);
    }
    // A request over the rate is refused before it does any work.
    e.tokens = Math.min(BURST, e.tokens + ((t - e.refilled) / 1000) * RATE_PER_SEC);
    e.refilled = t;
    if (e.tokens < 1) return { ok: false, code: "RATE_LIMITED", message: "Too many requests. Slow down for a moment", retryAfterSec: 1 };
    e.tokens -= 1;

    if (requestId) {
      const seen = e.answers.get(requestId);
      if (seen && t - seen.at < CACHE_MS) return seen.result; // a retry gets the first answer, the work is not done twice
    }
    // Someone who walked away is signed out after the idle time; the next call then says "Please sign in".
    if (t - e.lastUsed > IDLE_MS) { try { await e.api.logout(); } catch { /* nothing to sign out */ } }
    e.lastUsed = t;

    const pinKey = `pin:${station.id}`;
    if (method === "login") {
      const w = this.pins.wait(pinKey);
      if (w > 0) return { ok: false, code: "RATE_LIMITED", message: `Too many wrong PINs on this screen. Wait ${w} seconds`, retryAfterSec: w };
    }
    const run = this.run(e, method, args, pinKey);
    if (requestId) {
      e.answers.set(requestId, { at: t, result: run });
      if (e.answers.size > CACHE_MAX) { const oldest = e.answers.keys().next().value; if (oldest !== undefined) e.answers.delete(oldest); }
    }
    return run;
  }

  private async run(e: Entry, method: string, args: unknown[], pinKey: string): Promise<PosResult> {
    try {
      const fn = (e.api as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[method];
      if (typeof fn !== "function") return { ok: false, code: "NOT_AVAILABLE", message: "That is not available on a station" };
      const data = await fn(...args);
      if (method === "login") this.pins.ok(pinKey);
      return { ok: true, data: data === undefined ? null : data };
    } catch (err) {
      if (method === "login") this.pins.fail(pinKey);
      const message = err instanceof Error && err.message ? err.message : "That could not be done";
      // The stations' ceiling and the person's role both answer in plain words; a missing sign-in is a 401 so a screen can show the PIN pad.
      if (/^Please sign in/.test(message)) return { ok: false, code: "UNAUTHORIZED", message };
      if (/permission|not allowed to do that/i.test(message)) return { ok: false, code: "FORBIDDEN", message };
      return { ok: false, code: "REJECTED", message };
    }
  }

  /** Forget the handler sets of sessions that have ended (a removed or re-paired station, an expired session). */
  private sweep(t: number): void {
    if (t - this.lastSweep < SWEEP_MS) return;
    this.lastSweep = t;
    for (const [session, e] of this.entries) {
      if (!this.opts.gateway.sessionStation(session) || t - e.lastUsed > 12 * 3_600_000) this.entries.delete(session);
      else for (const [id, a] of e.answers) if (t - a.at >= CACHE_MS) e.answers.delete(id);
    }
  }

  clear(): void { this.entries.clear(); }
}

export type { UserService };
