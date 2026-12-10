import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { AuditService, ProductService, SaleService, ShiftService, migrate, migrations, type Db } from "../src/index.js";

const here = dirname(fileURLToPath(import.meta.url));

/** A database as version 12 left it: sales, a refund, a void, bank transfer, audit rows (synthetic data, see fixtures/v12.sql). */
function v12(): Db {
  const db = new Database(":memory:") as unknown as Db;
  // The dump lists tables alphabetically, so load it with foreign keys off and check them afterwards.
  db.pragma("foreign_keys = OFF");
  db.exec(readFileSync(join(here, "fixtures", "v12.sql"), "utf8"));
  db.pragma("foreign_keys = ON");
  expect(db.pragma("foreign_key_check")).toEqual([]);
  db.pragma("user_version = 12");
  return db;
}

const tables = (db: Db) => (db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]).map((r) => r.name);
const dump = (db: Db, t: string, cols = "*") => db.prepare(`SELECT ${cols} FROM ${t} ORDER BY rowid`).all();

describe("migration v13 on a version 12 database", () => {
  it("starts from a real version 12 fixture", () => {
    const db = v12();
    expect(db.pragma("user_version", { simple: true })).toBe(12);
    expect((db.prepare("SELECT COUNT(*) AS n FROM sales").get() as { n: number }).n).toBe(3);
    expect((db.prepare("SELECT COUNT(*) AS n FROM refunds").get() as { n: number }).n).toBe(1);
    expect((db.prepare("SELECT COUNT(*) AS n FROM audit_log").get() as { n: number }).n).toBe(2);
    expect(migrations[migrations.length - 1]!.version).toBeGreaterThanOrEqual(13);
  });

  it("keeps every existing row exactly as it was", () => {
    const db = v12();
    const before = new Map(tables(db).map((t) => [t, dump(db, t)]));
    const productCols = "id, sku, barcode, name, category_id, price_minor, cost_minor, tax_rate_bp, track_stock, reorder_level, active, created_at, updated_at, kind, unit, avg_cost, is_system";
    const beforeProducts = dump(db, "products", productCols);
    migrate(db);
    expect(db.pragma("user_version", { simple: true })).toBe(migrations[migrations.length - 1]!.version);
    for (const [t, rows] of before) {
      if (t === "products") expect(dump(db, "products", productCols), t).toEqual(beforeProducts);
      else if (t === "stock_movements") expect(dump(db, t, "id, product_id, qty_delta, reason, ref_type, ref_id, created_at, value_minor, sale_item_id"), t).toEqual(rows); // later migrations add variant_id
      else if (t === "categories") expect(dump(db, "categories", "id, name"), t).toEqual(rows);
      else if (["sales", "sale_items", "order_items"].includes(t)) continue; // later migrations add columns; money columns checked below
      else expect(dump(db, t), t).toEqual(rows);
    }
    expect(dump(db, "sales", "id, receipt_no, subtotal_minor, discount_minor, tax_minor, total_minor, status")).toEqual(
      (before.get("sales") as Record<string, unknown>[]).map((r) => ({ id: r.id, receipt_no: r.receipt_no, subtotal_minor: r.subtotal_minor, discount_minor: r.discount_minor, tax_minor: r.tax_minor, total_minor: r.total_minor, status: r.status })),
    );
  });

  it("gives old items and categories defaults that mean 'as before'", () => {
    const db = v12();
    migrate(db);
    const items = db.prepare("SELECT sell_type, has_variants, available, attributes_json FROM products").all() as Record<string, unknown>[];
    expect(items.length).toBeGreaterThan(0);
    for (const i of items) expect(i).toEqual({ sell_type: "standard", has_variants: 0, available: 1, attributes_json: "{}" });
    for (const c of db.prepare("SELECT parent_id, active, sort FROM categories").all() as Record<string, unknown>[]) expect(c).toEqual({ parent_id: null, active: 1, sort: 0 });
    for (const t of ["option_groups", "option_values", "item_option_groups", "category_option_groups", "variants", "item_templates"]) {
      expect((db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n, t).toBe(0);
    }
  });

  it("keeps selling, refunds and the append-only audit trail working after the upgrade", () => {
    const db = v12();
    migrate(db);
    const totalBefore = (db.prepare("SELECT SUM(total_minor) AS t FROM sales WHERE status = 'completed'").get() as { t: number }).t;
    const item = (db.prepare("SELECT id FROM products WHERE name = 'Item A'").get() as { id: string }).id;
    const shift = new ShiftService(db);
    const user = (db.prepare("SELECT id FROM users").get() as { id: string }).id;
    const sh = shift.current()?.id ?? shift.open(user, 0).id;
    const sale = new SaleService(db, "T1").checkout({ lines: [{ productId: item, qty: 1 }], payments: [{ method: "cash", amountMinor: 11_000 }], shiftId: sh, userId: user });
    expect(sale.totalMinor).toBe(11_000);
    const totalAfter = (db.prepare("SELECT SUM(total_minor) AS t FROM sales WHERE status = 'completed'").get() as { t: number }).t;
    expect(totalAfter - totalBefore).toBe(11_000);
    expect(() => db.prepare("UPDATE audit_log SET summary = 'x'").run()).toThrow(/cannot be changed/);
    expect(() => db.prepare("DELETE FROM audit_log").run()).toThrow(/cannot be changed/);
    expect(() => db.prepare("UPDATE refunds SET reason = 'x'").run()).toThrow(/cannot be changed/);
    new AuditService(db).record({ userId: user, userName: "Owner A", action: "x.y", entity: "t", summary: "still works" });
    expect((db.prepare("SELECT COUNT(*) AS n FROM audit_log").get() as { n: number }).n).toBe(3);
    expect(new ProductService(db).list().length).toBeGreaterThan(0);
  });

  it("enforces the new rules in the database itself", () => {
    const db = v12();
    migrate(db);
    const item = (db.prepare("SELECT id FROM products WHERE name = 'Item A'").get() as { id: string }).id;
    const ts = "2026-01-01T00:00:00.000Z";
    const insVariant = (id: string, key: string, sku: string | null = null) =>
      db.prepare("INSERT INTO variants (id, product_id, name, sku, price_minor, axis_key, axes_json, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)").run(id, item, "S", sku, 100, key, "[]", ts, ts);
    insVariant("v1", '[["size","s"]]', "SKU-1");
    expect(() => insVariant("v2", '[["size","s"]]')).toThrow(/UNIQUE/); // same combination twice
    expect(() => insVariant("v3", '[["size","m"]]', "SKU-1")).toThrow(/UNIQUE/); // same SKU twice
    expect(() => db.prepare("UPDATE products SET sell_type = 'bundle' WHERE id = ?").run(item)).toThrow(/CHECK/);
    const grp = (mode: string, req: number, min: number, max: number | null) =>
      db.prepare("INSERT INTO option_groups (id, name, mode, required, min_select, max_select, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)").run(`g${Math.random()}`, `G${Math.random()}`, mode, req, min, max, ts, ts);
    expect(() => grp("single", 0, 0, 2)).toThrow(/CHECK/); // pick-one is limited to 1
    expect(() => grp("multiple", 1, 0, null)).toThrow(/CHECK/); // required needs a minimum
    expect(() => grp("multiple", 0, 3, 2)).toThrow(/CHECK/); // max below min
    expect(() => grp("multiple", 0, 0, null)).not.toThrow();
  });
});
