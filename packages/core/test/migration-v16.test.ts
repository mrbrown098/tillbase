import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { OptionService, RefundService, SaleService, migrate, migrations, type Db } from "../src/index.js";

const here = dirname(fileURLToPath(import.meta.url));

function v15(): Db {
  const db = new Database(":memory:") as unknown as Db;
  db.pragma("foreign_keys = OFF");
  db.exec(readFileSync(join(here, "fixtures", "v15.sql"), "utf8"));
  db.pragma("foreign_keys = ON");
  db.pragma("user_version = 15");
  return db;
}
const TABLES = ["sales", "sale_items", "payments", "refunds", "refund_items", "stock_movements", "audit_log", "products", "shifts", "users", "option_groups"];
/** Runs the migrations up to and including `version`, the way a database at that release would have been migrated. */
function migrateTo(db: Db, version: number): void {
  for (const m of migrations) {
    if (m.version <= (db.pragma("user_version", { simple: true }) as number) || m.version > version) continue;
    db.transaction(() => { db.exec(m.sql); db.pragma(`user_version = ${m.version}`); })();
  }
}
const all = (db: Db, t: string) => db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all();

describe("migration v16 on a version 15 database", () => {
  it("leaves sales, refunds, stock and audit rows exactly as they were, and existing choices use no stock", () => {
    const db = v15();
    const before = Object.fromEntries(TABLES.map((t) => [t, all(db, t)]));
    expect(before.sales!.length).toBe(1);
    expect(before.refunds!.length).toBe(1);
    expect(before.audit_log!.length).toBeGreaterThan(0);
    migrateTo(db, 16);
    expect(db.pragma("user_version", { simple: true })).toBe(16);
    for (const t of TABLES) expect(all(db, t)).toEqual(before[t]);
    expect(db.prepare("SELECT name, price_delta_minor, ingredient_id, ingredient_qty, ingredient_mode, replaces_id, replaces_qty FROM option_values").all()).toEqual([
      { name: "Extra A", price_delta_minor: 100, ingredient_id: null, ingredient_qty: 0, ingredient_mode: "add", replaces_id: null, replaces_qty: 0 },
    ]);
  });

  it("old sales still read and refund, and an old choice can be given an ingredient afterwards", () => {
    const db = v15();
    migrate(db);
    const sales = new SaleService(db, "T");
    const sale = sales.get((db.prepare("SELECT id FROM sales").get() as { id: string }).id)!;
    expect(sale.items[0]!.options[0]).toMatchObject({ name: "Extra A", qty: 1 });
    expect(sale.items[0]!.options[0]!.stock).toBeUndefined();
    const userId = (db.prepare("SELECT id FROM users").get() as { id: string }).id;
    const shiftId = (db.prepare("SELECT id FROM shifts").get() as { id: string }).id;
    new RefundService(db).refund({ saleId: sale.id, lines: [{ saleItemId: sale.items[0]!.id, qty: 1 }], reason: "r", restock: true, method: "cash" }, { userId, userName: "Owner A", shiftId });
    const ing = db.prepare("INSERT INTO products (id, kind, name, unit, price_minor, cost_minor, avg_cost, tax_rate_bp, track_stock, reorder_level, active, created_at, updated_at, is_system) VALUES ('ing','ingredient','Ingredient A','kg',0,0,0,0,1,0,1,'t','t',0)").run();
    expect(ing.changes).toBe(1);
    db.prepare("INSERT INTO stock_movements (id, product_id, qty_delta, reason, created_at, value_minor) VALUES ('m','ing',5,'purchase','t',0)").run();
    const g = new OptionService(db).get("g1")!;
    new OptionService(db).save({ id: "g1", name: g.name, mode: g.mode, values: [{ id: "v1", name: "Extra A", ingredient: { productId: "ing", qty: 1 } }] });
    const itemId = (db.prepare("SELECT product_id FROM item_option_groups").get() as { product_id: string }).product_id;
    sales.checkout({ userId, shiftId, lines: [{ productId: itemId, qty: 2, options: [{ groupId: "g1", valueId: "v1" }] }], payments: [{ method: "cash", amountMinor: 10_000 }] });
    expect(db.prepare("SELECT SUM(qty_delta) q FROM stock_movements WHERE product_id = 'ing'").get()).toEqual({ q: 3 });
  });
});
