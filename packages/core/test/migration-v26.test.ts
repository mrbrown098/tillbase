import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { OrderService, migrate, migrations, type Db } from "../src/index.js";

const here = dirname(fileURLToPath(import.meta.url));
const TABLES = ["sales", "sale_items", "payments", "refunds", "stock_movements", "audit_log", "users", "settings"];
const all = (db: Db, t: string) => (db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all() as Record<string, unknown>[]).map((r) => { if (t === "stock_movements") { const { variant_id: _v, ...rest } = r; return rest; } return r; });

describe("migration v26 (kitchen status per item) on a version 15 database", () => {
  it("keeps every existing row; items follow their order until a screen sets them", () => {
    const db = new Database(":memory:") as unknown as Db;
    db.pragma("foreign_keys = OFF");
    db.exec(readFileSync(join(here, "fixtures", "v15.sql"), "utf8"));
    db.pragma("foreign_keys = ON");
    db.pragma("user_version = 15");
    const before = Object.fromEntries(TABLES.map((t) => [t, all(db, t)]));
    migrate(db);
    for (const t of TABLES) expect(all(db, t)).toEqual(before[t]);
    expect(db.prepare("SELECT COUNT(*) AS n FROM order_items WHERE kitchen_status IS NOT NULL").get()).toEqual({ n: 0 });
    expect(migrations[migrations.length - 1]!.version).toBeGreaterThanOrEqual(26);
    expect(() => db.prepare("UPDATE order_items SET kitchen_status = 'cooked'").run()).not.toThrow(); // no rows yet: nothing to refuse
    db.prepare("INSERT INTO categories (id, name) VALUES ('c1', 'Category A')").run();
    const orders = new OrderService(db, "T1");
    expect(orders.kitchen()).toEqual([]);
  });
  it("refuses an unknown status", () => {
    const db = new Database(":memory:") as unknown as Db;
    migrate(db);
    db.prepare("INSERT INTO products (id, name, price_minor, created_at, updated_at) VALUES ('p', 'Item A', 100, 'x', 'x')").run();
    db.prepare("INSERT INTO orders (id, token_date, token, type, user_id, created_at) VALUES ('o', '2026-12-24', 1, 'takeaway', NULL, 'x')").run();
    expect(() => db.prepare("INSERT INTO order_items (id, order_id, product_id, qty, modifiers, kitchen_status) VALUES ('i', 'o', 'p', 1, '[]', 'cooked')").run()).toThrow();
  });
});
