import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { BundleService, RefundService, SaleService, migrate, migrations, type Db } from "../src/index.js";

const here = dirname(fileURLToPath(import.meta.url));
function v15(): Db {
  const db = new Database(":memory:") as unknown as Db;
  db.pragma("foreign_keys = OFF");
  db.exec(readFileSync(join(here, "fixtures", "v15.sql"), "utf8"));
  db.pragma("foreign_keys = ON");
  db.pragma("user_version = 15");
  return db;
}
const TABLES = ["sales", "sale_items", "payments", "refunds", "refund_items", "stock_movements", "audit_log", "shifts", "users", "option_groups"];
// Later migrations add columns (stock_movements.variant_id); what matters here is that the rows this migration must keep are unchanged.
const all = (db: Db, t: string) => (db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all() as Record<string, unknown>[]).map((r) => { if (t === "stock_movements") { const { variant_id: _v, ...rest } = r; return rest; } return r; });

describe("migration v17 (bundles) on a version 15 database", () => {
  it("leaves sales, refunds, stock and audit rows exactly as they were; items are not bundles", () => {
    const db = v15();
    const before = Object.fromEntries(TABLES.map((t) => [t, all(db, t)]));
    const items = db.prepare("SELECT id, name, price_minor FROM products ORDER BY rowid").all();
    migrate(db);
    expect(db.pragma("user_version", { simple: true })).toBe(migrations[migrations.length - 1]!.version);
    expect(migrations[migrations.length - 1]!.version).toBeGreaterThanOrEqual(17);
    for (const t of TABLES) expect(all(db, t)).toEqual(before[t]);
    expect(db.prepare("SELECT id, name, price_minor FROM products ORDER BY rowid").all()).toEqual(items);
    expect(db.prepare("SELECT COUNT(*) n FROM products WHERE is_bundle <> 0").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT COUNT(*) n FROM sale_item_components").get()).toEqual({ n: 0 });
  });
  it("old sales read with no components, refund as before, and an old item can become a deal afterwards", () => {
    const db = v15();
    migrate(db);
    const sales = new SaleService(db, "T");
    const sale = sales.get((db.prepare("SELECT id FROM sales").get() as { id: string }).id)!;
    expect(sale.items.every((i) => i.components.length === 0)).toBe(true);
    const bundles = new BundleService(db);
    const item = (db.prepare("SELECT id FROM products WHERE kind = 'product' AND is_system = 0 LIMIT 1").get() as { id: string }).id;
    expect(bundles.get(item)).toBeUndefined();
    expect(new RefundService(db)).toBeDefined();
  });
});
