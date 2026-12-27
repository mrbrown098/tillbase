import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { BarcodeService, ProductService, lookupCode, migrate, type Db } from "../src/index.js";

const here = dirname(fileURLToPath(import.meta.url));
const TABLES = ["products", "sales", "sale_items", "payments", "stock_movements", "audit_log", "users", "customers", "customer_ledger"];
const all = (db: Db, t: string) => (db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all() as Record<string, unknown>[]).map((r) => { const { sold_by_weight: _w, ...rest } = r; return rest; });

describe("migration v28 (retail) on a version 15 database", () => {
  it("keeps every existing row; old barcodes still scan; nothing is sold by weight", () => {
    const db = new Database(":memory:") as unknown as Db;
    db.pragma("foreign_keys = OFF");
    db.exec(readFileSync(join(here, "fixtures", "v15.sql"), "utf8"));
    db.pragma("foreign_keys = ON");
    db.pragma("user_version = 15");
    const before = Object.fromEntries(TABLES.map((t) => [t, all(db, t)]));
    const withCode = db.prepare("SELECT id, barcode FROM products WHERE barcode IS NOT NULL LIMIT 1").get() as { id: string; barcode: string } | undefined;
    migrate(db);
    for (const t of TABLES) {
      const keys = Object.keys(before[t]![0] ?? {});
      expect(all(db, t).map((r) => Object.fromEntries(keys.map((k) => [k, r[k]])))).toEqual(before[t]);
    }
    expect((db.prepare("SELECT COUNT(*) AS n FROM products WHERE sold_by_weight = 1").get() as { n: number }).n).toBe(0);
    if (withCode) expect(lookupCode(db, withCode.barcode)?.productId).toBe(withCode.id);
    const p = new ProductService(db).create({ name: "Item A", priceMinor: 100 });
    new BarcodeService(db).add(p.id, "EXTRA-1");
    expect(lookupCode(db, "EXTRA-1")?.productId).toBe(p.id);
    expect((db.prepare("SELECT COUNT(*) AS n FROM stock_counts").get() as { n: number }).n).toBe(0);
  });
});
