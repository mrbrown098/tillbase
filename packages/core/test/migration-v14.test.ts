import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { RefundService, SaleService, ShiftService, migrate, migrations, type Db } from "../src/index.js";

const here = dirname(fileURLToPath(import.meta.url));

function v12(): Db {
  const db = new Database(":memory:") as unknown as Db;
  db.pragma("foreign_keys = OFF");
  db.exec(readFileSync(join(here, "fixtures", "v12.sql"), "utf8"));
  db.pragma("foreign_keys = ON");
  db.pragma("user_version = 12");
  return db;
}
const rows = (db: Db, sql: string) => db.prepare(sql).all();
const OLD_ITEM_COLS = "id, sale_id, product_id, name, qty, unit_price_minor, discount_minor, tax_rate_bp, tax_minor, total_minor, cogs_minor";

describe("migration v14 on a version 12 database (with v13 applied on the way)", () => {
  it("leaves every existing sale line exactly as it was and marks it as made before server pricing", () => {
    const db = v12();
    const sales = rows(db, "SELECT * FROM sales ORDER BY rowid");
    const items = rows(db, `SELECT ${OLD_ITEM_COLS} FROM sale_items ORDER BY rowid`);
    const payments = rows(db, "SELECT * FROM payments ORDER BY rowid");
    const refunds = rows(db, "SELECT * FROM refunds ORDER BY rowid");
    const audit = rows(db, "SELECT * FROM audit_log ORDER BY rowid");
    expect(items.length).toBeGreaterThanOrEqual(4);

    migrate(db);
    expect(db.pragma("user_version", { simple: true })).toBe(migrations[migrations.length - 1]!.version);
    expect(migrations[migrations.length - 1]!.version).toBeGreaterThanOrEqual(14);

    expect(rows(db, "SELECT * FROM sales ORDER BY rowid")).toEqual(sales);
    expect(rows(db, `SELECT ${OLD_ITEM_COLS} FROM sale_items ORDER BY rowid`)).toEqual(items);
    expect(rows(db, "SELECT * FROM payments ORDER BY rowid")).toEqual(payments);
    expect(rows(db, "SELECT * FROM refunds ORDER BY rowid")).toEqual(refunds);
    expect(rows(db, "SELECT * FROM audit_log ORDER BY rowid")).toEqual(audit);
    for (const r of rows(db, "SELECT variant_id, variant_name, options_json, pricing_json FROM sale_items") as Record<string, unknown>[]) {
      expect(r).toEqual({ variant_id: null, variant_name: null, options_json: "[]", pricing_json: null });
    }
    // reading an old sale through the service gives "no pricing record", not an error and not invented data
    const old = new SaleService(db, "T1").get((sales[0] as { id: string }).id)!;
    expect(old.items.every((i) => i.variantId === null && i.options.length === 0 && i.pricing === null)).toBe(true);
    expect(old.totalMinor).toBe((sales[0] as { total_minor: number }).total_minor);
  });

  it("keeps refunding, voiding and selling after the upgrade, and new sales carry their pricing", () => {
    const db = v12();
    migrate(db);
    const user = (db.prepare("SELECT id FROM users").get() as { id: string }).id;
    const shift = new ShiftService(db).current()!.id;
    const bank = db.prepare("SELECT id FROM sales WHERE receipt_no IN (SELECT receipt_no FROM sales) AND id IN (SELECT sale_id FROM payments WHERE method = 'bank_transfer')").get() as { id: string };
    const oldSale = new SaleService(db, "T1").get(bank.id)!;
    const refund = new RefundService(db).refund({ saleId: bank.id, lines: [{ saleItemId: oldSale.items[0]!.id, qty: 1 }], reason: "after upgrade", restock: true, method: "bank_transfer" }, { userId: user, userName: "Owner A", shiftId: shift });
    expect(refund.amountMinor).toBe(10_450);

    const item = (db.prepare("SELECT id FROM products WHERE name = 'Item A'").get() as { id: string }).id;
    const s = new SaleService(db, "T1").checkout({ lines: [{ productId: item, qty: 1 }], payments: [{ method: "cash", amountMinor: 20_000 }], shiftId: shift, userId: user });
    expect(s.items[0]!.pricing).toMatchObject({ quotedUnitPriceMinor: 10_000, soldUnitPriceMinor: 10_000, override: null });
    const stored = db.prepare("SELECT pricing_json, options_json FROM sale_items WHERE id = ?").get(s.items[0]!.id) as { pricing_json: string; options_json: string };
    expect(JSON.parse(stored.pricing_json)).toMatchObject({ quotedUnitPriceMinor: 10_000 });
    expect(stored.options_json).toBe("[]");
  });

  it("adds the same four columns to open order items, empty for old rows", () => {
    const db = v12();
    migrate(db);
    const cols = (db.prepare("PRAGMA table_info(order_items)").all() as { name: string; notnull: number; dflt_value: string | null }[]);
    for (const c of ["variant_id", "variant_name", "options_json", "pricing_json"]) expect(cols.map((x) => x.name), c).toContain(c);
    expect(cols.find((c) => c.name === "options_json")).toMatchObject({ notnull: 1, dflt_value: "'[]'" });
  });
});
