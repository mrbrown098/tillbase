import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadPosCatalog, migrate, migrations, type Db } from "../src/index.js";

const here = dirname(fileURLToPath(import.meta.url));
const TABLES = ["sales", "sale_items", "payments", "refunds", "refund_items", "stock_movements", "audit_log", "shifts", "users", "option_groups"];
// Later migrations add columns (stock_movements.variant_id); what matters here is that the rows this migration must keep are unchanged.
const all = (db: Db, t: string) => (db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all() as Record<string, unknown>[]).map((r) => { if (t === "stock_movements") { const { variant_id: _v, ...rest } = r; return rest; } return r; });

describe("migration v18 (availability) on a version 15 database", () => {
  it("keeps every existing row, and nothing is sold out or scheduled afterwards", () => {
    const db = new Database(":memory:") as unknown as Db;
    db.pragma("foreign_keys = OFF");
    db.exec(readFileSync(join(here, "fixtures", "v15.sql"), "utf8"));
    db.pragma("foreign_keys = ON");
    db.pragma("user_version = 15");
    const before = Object.fromEntries(TABLES.map((t) => [t, all(db, t)]));
    migrate(db);
    expect(migrations[migrations.length - 1]!.version).toBeGreaterThanOrEqual(18);
    for (const t of TABLES) expect(all(db, t)).toEqual(before[t]);
    expect(db.prepare("SELECT COUNT(*) n FROM availability_rules").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT COUNT(*) n FROM products WHERE sold_out_on IS NOT NULL").get()).toEqual({ n: 0 });
    expect(loadPosCatalog(db).items.every((i) => i.unavailableReason === null || i.available === false)).toBe(true);
  });
});
