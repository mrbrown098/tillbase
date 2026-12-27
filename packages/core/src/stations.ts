import { randomBytes, randomInt, randomUUID } from "node:crypto";
import type { Db } from "./db.js";
import { DUMMY_SALT, same, slow } from "./device-auth.js";
import { permissionsOf, type Permission } from "./permissions.js";
import type { Role } from "./permissions.js";
import { normalizeTunnelHost } from "./owner-view.js";

/**
 * Stations (ADR 0001): screens that connect to this computer, which is the only writer of the database.
 *
 * - The owner adds a station (a name and a kind). It starts "waiting".
 * - The owner makes a one-time pairing code for it: 9 digits like the owner phone view, valid 5 minutes, burned after 5 wrong tries,
 *   only a slow salted hash is kept, and a new code replaces any earlier unused one.
 * - The device types the code and gets a station token once. Only the token's hash is kept. Removing the station kills the token at once.
 * - What a station may ever do is its kind's ceiling. The signed-in person's role must allow an action too (see `stationAllows`).
 */

export const stationKinds = ["counter", "kitchen", "bar", "office"] as const;
export type StationKind = (typeof stationKinds)[number];
/** The owner phone is the existing owner view device. It is listed with the stations but lives in its own tables and gateway. */
export type StationListKind = StationKind | "owner_phone";

/** Abilities that exist only for stations. They are not part of any person's role. */
export type StationAbility = Permission | "kitchen.view" | "kitchen.update" | "owner.view";

const managerLevel = permissionsOf("manager");
const CEILING: Record<StationListKind, readonly StationAbility[]> = {
  // A counter can do what a cashier or manager does. Settings, staff, audit and station management stay on the server computer.
  counter: [...managerLevel, "kitchen.view", "kitchen.update"],
  kitchen: ["kitchen.view", "kitchen.update"],
  bar: ["kitchen.view", "kitchen.update"],
  office: ["reports.view", "products.manage", "stock.adjust", "purchases.manage", "expenses.manage", "attendance.manage", "customers.use", "customers.manage", "khata.use", "khata.manage", "finance.view", "customers.view_spend", "installments.view", "installments.collect", "installments.manage"],
  owner_phone: ["owner.view"],
};

const SCREENS: Record<StationListKind, readonly string[]> = {
  counter: ["checkout", "orders", "customers", "shifts", "receipts", "kitchen"],
  kitchen: ["kitchen"],
  bar: ["kitchen"],
  office: ["reports", "stock", "purchases", "catalogue", "customers", "expenses"],
  owner_phone: ["owner-view"],
};

export const stationCeiling = (kind: StationListKind): StationAbility[] => [...CEILING[kind]];
export const stationScreens = (kind: StationListKind): string[] => [...SCREENS[kind]];

/**
 * Two keys must both allow an action: the station's ceiling and the person's role. A station with nobody signed in
 * (a kitchen wall screen) passes `role: null` and gets only abilities in the ceiling that no person is needed for.
 */
export function stationAllows(kind: StationListKind, role: Role | null, ability: StationAbility): boolean {
  if (!CEILING[kind].includes(ability)) return false;
  if (ability === "kitchen.view" || ability === "kitchen.update" || ability === "owner.view") return kind !== "counter" || role !== null;
  return role !== null && permissionsOf(role).includes(ability as Permission);
}

export interface Station {
  id: string;
  name: string;
  kind: StationListKind;
  /** waiting: created, not paired yet. paired: has a token. */
  status: "waiting" | "paired";
  createdAt: string;
  pairedAt: string | null;
  lastSeenAt: string | null;
  screens: string[];
  /** Kitchen and bar: the categories this screen handles. Empty means everything. */
  categoryIds: string[];
}

const CODE_TTL_MS = 5 * 60_000;
const CODE_MAX_FAILS = 5;
const MAX_STATIONS = 20;
const SEEN_EVERY_MS = 30_000;

interface Row { id: string; name: string; kind: StationKind; secret_salt: string | null; secret_hash: string | null; created_at: string; paired_at: string | null; last_seen_at: string | null; removed_at: string | null }

export class StationService {
  constructor(private readonly db: Db, private readonly now: () => number = Date.now) {}

  private iso(): string { return new Date(this.now()).toISOString(); }
  private toStation(r: Row): Station {
    return { id: r.id, name: r.name, kind: r.kind, status: r.secret_hash ? "paired" : "waiting", createdAt: r.created_at, pairedAt: r.paired_at, lastSeenAt: r.last_seen_at, screens: stationScreens(r.kind), categoryIds: (this.db.prepare("SELECT category_id FROM station_categories WHERE station_id = ? ORDER BY category_id").all(r.id) as { category_id: string }[]).map((c) => c.category_id) };
  }

  /** Stations the owner has added (not removed), then the owner's paired phones, listed together. */
  list(): Station[] {
    const rows = this.db.prepare("SELECT * FROM stations WHERE removed_at IS NULL ORDER BY created_at, rowid").all() as Row[];
    const phones = this.db.prepare("SELECT id, name, created_at, last_used_at FROM owner_view_devices WHERE revoked_at IS NULL ORDER BY created_at").all() as { id: string; name: string; created_at: string; last_used_at: string | null }[];
    return [
      ...rows.map((r) => this.toStation(r)),
      ...phones.map((p): Station => ({ id: p.id, name: p.name, kind: "owner_phone", status: "paired", createdAt: p.created_at, pairedAt: p.created_at, lastSeenAt: p.last_used_at, screens: stationScreens("owner_phone"), categoryIds: [] })),
    ];
  }

  get(id: string): Station | null {
    const r = this.db.prepare("SELECT * FROM stations WHERE id = ? AND removed_at IS NULL").get(id) as Row | undefined;
    return r ? this.toStation(r) : null;
  }

  create(input: { name: string; kind: StationKind }, ownerId: string): Station {
    const name = String(input?.name ?? "").trim().replace(/\s+/g, " ");
    if (name.length < 1 || name.length > 60) throw new Error("Give the station a name, up to 60 letters (for example Counter 2 or Kitchen)");
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f]/.test(name)) throw new Error("That name has characters that cannot be used");
    if (!stationKinds.includes(input?.kind)) throw new Error("Choose what the station is for: counter, kitchen, bar or office");
    const active = (this.db.prepare("SELECT COUNT(*) AS n FROM stations WHERE removed_at IS NULL").get() as { n: number }).n;
    if (active >= MAX_STATIONS) throw new Error(`At most ${MAX_STATIONS} stations can be added. Remove one first`);
    if (this.db.prepare("SELECT 1 FROM stations WHERE name = ? COLLATE NOCASE AND removed_at IS NULL").get(name)) throw new Error("A station with that name already exists");
    const id = randomUUID();
    this.db.prepare("INSERT INTO stations (id, name, kind, created_by, created_at) VALUES (?, ?, ?, ?, ?)").run(id, name, input.kind, ownerId, this.iso());
    return this.get(id)!;
  }

  rename(id: string, name: string): Station {
    const s = this.get(id);
    if (!s) throw new Error("Station not found");
    const n = String(name ?? "").trim().replace(/\s+/g, " ");
    if (n.length < 1 || n.length > 60) throw new Error("Give the station a name, up to 60 letters");
    if (this.db.prepare("SELECT 1 FROM stations WHERE name = ? COLLATE NOCASE AND removed_at IS NULL AND id <> ?").get(n, id)) throw new Error("A station with that name already exists");
    this.db.prepare("UPDATE stations SET name = ? WHERE id = ?").run(n, id);
    return this.get(id)!;
  }

  /** Remove a station: its token stops working at once. Nothing else is deleted. */
  remove(id: string): Station {
    const s = this.get(id);
    if (!s) throw new Error("Station not found");
    this.db.transaction(() => {
      this.db.prepare("UPDATE stations SET removed_at = ?, secret_salt = NULL, secret_hash = NULL WHERE id = ?").run(this.iso(), id);
      this.db.prepare("DELETE FROM station_pairings WHERE station_id = ? AND used_at IS NULL").run(id);
    })();
    return s;
  }

  /** A one-time code to type on the device. Pairing an already paired station replaces its token (use it when a device is lost or reset). */
  createPairing(stationId: string, ownerId: string): { code: string; expiresAt: string } {
    if (!this.get(stationId)) throw new Error("Station not found");
    const digits = String(randomInt(0, 1_000_000_000)).padStart(9, "0");
    const code = `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`;
    const expires = new Date(this.now() + CODE_TTL_MS).toISOString();
    const salt = randomBytes(16).toString("hex");
    this.db.transaction(() => {
      this.db.prepare("DELETE FROM station_pairings WHERE used_at IS NULL").run(); // only one code is live at a time, so a device never has to guess which
      this.db.prepare("INSERT INTO station_pairings (id, station_id, code_salt, code_hash, created_by, expires_at) VALUES (?, ?, ?, ?, ?, ?)").run(randomUUID(), stationId, salt, slow(digits, salt), ownerId, expires);
    })();
    return { code, expiresAt: expires };
  }

  /** Swap a valid code for a station token. null for any bad, used, expired or burned code, with no detail. */
  pair(code: string): { station: Station; token: string; createdBy: string } | null {
    const digits = String(code ?? "").replace(/\D/g, "");
    const row = this.db.prepare("SELECT id, station_id, code_salt, code_hash, created_by, expires_at, fails FROM station_pairings WHERE used_at IS NULL ORDER BY expires_at DESC LIMIT 1").get() as
      | { id: string; station_id: string; code_salt: string; code_hash: string; created_by: string; expires_at: string; fails: number } | undefined;
    if (!row || Date.parse(row.expires_at) < this.now() || row.fails >= CODE_MAX_FAILS) return null;
    if (digits.length !== 9 || !same(slow(digits, row.code_salt), row.code_hash)) {
      this.db.prepare("UPDATE station_pairings SET fails = fails + 1 WHERE id = ?").run(row.id);
      return null;
    }
    if (!this.get(row.station_id)) return null;
    const secret = randomBytes(32).toString("base64url");
    const salt = randomBytes(16).toString("hex");
    const at = this.iso();
    this.db.transaction(() => {
      this.db.prepare("UPDATE station_pairings SET used_at = ? WHERE id = ?").run(at, row.id);
      this.db.prepare("UPDATE stations SET secret_salt = ?, secret_hash = ?, paired_at = ?, last_seen_at = ? WHERE id = ?").run(salt, slow(secret, salt), at, at, row.station_id);
    })();
    return { station: this.get(row.station_id)!, token: `tbst1.${row.station_id}.${secret}`, createdBy: row.created_by };
  }

  /** The station behind a token, if genuine and not removed. Updates "last seen" at most every 30 seconds, so a polling screen does not write all day. */
  checkToken(token: string): Station | null {
    const m = /^tbst1\.([0-9a-f-]{36})\.([A-Za-z0-9_-]{20,64})$/.exec(String(token));
    if (!m) return null;
    const row = this.db.prepare("SELECT * FROM stations WHERE id = ? AND removed_at IS NULL").get(m[1]) as Row | undefined;
    // A well-formed token always costs one hash, so a wrong id and a wrong secret take the same time.
    const ok = same(slow(m[2]!, row?.secret_salt ?? DUMMY_SALT), row?.secret_hash ?? slow("x", DUMMY_SALT));
    if (!row || !row.secret_hash || !ok) return null;
    const t = this.now();
    if (!row.last_seen_at || t - Date.parse(row.last_seen_at) >= SEEN_EVERY_MS) {
      row.last_seen_at = this.iso();
      this.db.prepare("UPDATE stations SET last_seen_at = ? WHERE id = ?").run(row.last_seen_at, row.id);
    }
    return this.toStation(row);
  }

  /** Changes whenever a station is paired again or removed, so a gateway can tell its sessions are out of date. Not the secret itself. */
  stamp(id: string): string | null {
    const r = this.db.prepare("SELECT secret_salt FROM stations WHERE id = ? AND removed_at IS NULL AND secret_hash IS NOT NULL").get(id) as { secret_salt: string } | undefined;
    return r?.secret_salt ?? null;
  }

  config(): StationServerConfig {
    const r = this.db.prepare("SELECT enabled, port, lan, tunnel_host FROM station_config WHERE id = 1").get() as { enabled: number; port: number; lan: number; tunnel_host: string | null };
    return { enabled: r.enabled === 1, port: r.port, lan: r.lan === 1, tunnelHost: r.tunnel_host };
  }
  setConfig(c: { enabled: boolean; port: number; lan: boolean; tunnelHost?: string | null }): StationServerConfig {
    if (!Number.isInteger(c.port) || c.port < 1024 || c.port > 65535) throw new Error("The port must be a number from 1024 to 65535");
    const host = c.tunnelHost === undefined ? this.config().tunnelHost : c.tunnelHost === null || String(c.tunnelHost).trim() === "" ? null : normalizeTunnelHost(c.tunnelHost);
    this.db.prepare("UPDATE station_config SET enabled = ?, port = ?, lan = ?, tunnel_host = ?, updated_at = ? WHERE id = 1").run(c.enabled ? 1 : 0, c.port, c.lan ? 1 : 0, host, this.iso());
    return this.config();
  }
}

export interface StationServerConfig { enabled: boolean; port: number; lan: boolean; tunnelHost: string | null }
/** The switches plus what the app knows about the listener (filled in by the app, not the database). */
export interface StationServerStatus extends StationServerConfig { listening?: boolean; address?: string | null; problem?: string | null; stations: Station[] }
