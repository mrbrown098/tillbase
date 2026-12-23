import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { migrate, migrations, type Db } from "../src/index.js";

const here = dirname(fileURLToPath(import.meta.url));
const TABLES = ["sales", "sale_items", "payments", "refunds", "refund_items", "stock_movements", "audit_log", "shifts", "users", "option_groups"];
// Later migrations add columns (stock_movements.variant_id); what matters here is that the rows this migration must keep are unchanged.
const all = (db: Db, t: string) => (db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all() as Record<string, unknown>[]).map((r) => { if (t === "stock_movements") { const { variant_id: _v, ...rest } = r; return rest; } return r; });

describe("migration v23 (stations) on a version 15 database", () => {
  it("keeps every existing row; no station exists and the station gateway is off", () => {
    const db = new Database(":memory:") as unknown as Db;
    db.pragma("foreign_keys = OFF");
    db.exec(readFileSync(join(here, "fixtures", "v15.sql"), "utf8"));
    db.pragma("foreign_keys = ON");
    db.pragma("user_version = 15");
    const before = Object.fromEntries(TABLES.map((t) => [t, all(db, t)]));
    migrate(db);
    for (const t of TABLES) expect(all(db, t)).toEqual(before[t]);
    expect(db.prepare("SELECT COUNT(*) AS n FROM stations").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT enabled, port, lan FROM station_config").all()).toEqual([{ enabled: 0, port: 8788, lan: 0 }]);
    const owner = (db.prepare("SELECT id FROM users LIMIT 1").get() as { id: string }).id;
    const add = (name: string, kind: string) => db.prepare("INSERT INTO stations (id, name, kind, created_by, created_at) VALUES (?, ?, ?, ?, '2026-01-01T00:00:00.000Z')").run(`s-${name}`, name, kind, owner);
    add("Kitchen", "kitchen");
    expect(() => add("kitchen", "bar")).toThrow(); // names are unique, ignoring case
    expect(() => add("Phone", "owner_phone")).toThrow(); // phones are not stations
    db.prepare("UPDATE stations SET removed_at = '2026-01-02T00:00:00.000Z' WHERE name = 'Kitchen'").run();
    expect(() => add("kitchen", "bar")).not.toThrow(); // a removed station frees its name
    expect(migrations[migrations.length - 1]!.version).toBeGreaterThanOrEqual(23);
  });
});
