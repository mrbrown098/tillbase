import { describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { InventoryService, loadPosCatalog, openDatabase } from "../src/index.js";
import * as core from "../src/index.js";

// The seed is a plain script (scripts/seed-demo-fastfood.mjs); it takes the core package as an argument.
const seedPath = resolve(fileURLToPath(import.meta.url), "..", "..", "..", "..", "scripts", "seed-demo-fastfood.mjs");
const { seedFastFood } = (await import(/* @vite-ignore */ seedPath)) as { seedFastFood: (c: unknown, db: unknown) => { itemIds: Record<string, string>; shiftId: string } };

describe("synthetic fast-food demo seed", () => {
  const db = openDatabase(":memory:");
  const ids = seedFastFood(core, db).itemIds;

  it("builds a menu with categories, sized stock, add-ons and deals", () => {
    const cat = loadPosCatalog(db);
    const names = cat.items.map((i) => i.name);
    for (const n of ["Burger A", "Burger B", "Fries", "Cola", "Juice A", "Combo A", "Combo B", "Dessert A", "Dessert B"]) expect(names).toContain(n);
    const juice = cat.items.find((i) => i.name === "Juice A")!;
    expect(juice.variantStock).toBe(true);
    expect(juice.variants.map((v) => v.name).sort()).toEqual(["L", "M", "S"]);
    expect(db.prepare("SELECT COUNT(*) n FROM option_groups").get()).toEqual({ n: 1 });
  });

  it("has trading for today and consistent money", () => {
    const s = db.prepare("SELECT COUNT(*) n, SUM(total_minor) t FROM sales").get() as { n: number; t: number };
    expect(s.n).toBe(32);
    expect(Number.isInteger(s.t)).toBe(true);
    expect(db.prepare("SELECT COUNT(*) n FROM shifts WHERE status = 'open'").get()).toEqual({ n: 1 });
  });

  it("shows low stock and a sold-out item, and decremented the deal's parts", () => {
    const low = new InventoryService(db).lowStock().map((l) => l.name);
    expect(low).toContain("Chicken piece");
    expect(new InventoryService(db).stockOf(ids.soldOut!)).toBe(0);
    const soldOut = loadPosCatalog(db).items.find((i) => i.id === ids.soldOut)!;
    expect(soldOut.stock).toBe(0);
    const used = db.prepare("SELECT COALESCE(SUM(-qty_delta),0) q FROM stock_movements WHERE ref_type = 'sale' AND product_id IN (SELECT id FROM products WHERE name = 'Potato')").get() as { q: number };
    expect(used.q).toBeGreaterThan(0);
  });

  it("sells the deal with its chosen parts recorded", () => {
    const parts = db.prepare("SELECT c.slot_name s, c.name n FROM sale_item_components c JOIN sale_items i ON i.id = c.sale_item_id WHERE i.product_id = ? ORDER BY c.rowid").all(ids.combo!) as { s: string; n: string }[];
    expect(parts.map((x) => x.s)).toEqual(["Main", "Side", "Drink"]);
  });

  it("uses only made-up names", () => {
    const all = (db.prepare("SELECT name FROM products").pluck().all() as string[]).join(" ").toLowerCase();
    for (const real of ["mcdonald", "kfc", "burger king", "big mac", "coca", "pepsi", "whopper"]) expect(all).not.toContain(real);
  });

  it("can be run twice on separate databases with the same result", () => {
    const db2 = openDatabase(":memory:");
    seedFastFood(core, db2);
    expect(db2.prepare("SELECT COUNT(*) n FROM products").get()).toEqual(db.prepare("SELECT COUNT(*) n FROM products").get());
  });
});
