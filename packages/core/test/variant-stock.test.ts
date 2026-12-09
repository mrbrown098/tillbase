import { beforeEach, describe, expect, it } from "vitest";
import {
  BundleService, InventoryService, ProductService, PurchaseService, RefundService, SaleService, ShiftService, UserService, VariantService, VariantStockService,
  loadPosCatalog, openDatabase, type Db,
} from "../src/index.js";

let db: Db;
let products: ProductService;
let inv: InventoryService;
let vs: VariantStockService;
let sales: SaleService;
let userId: string;
let shiftId: string;

beforeEach(() => {
  db = openDatabase(":memory:");
  products = new ProductService(db);
  inv = new InventoryService(db);
  vs = new VariantStockService(db);
  sales = new SaleService(db, "T1");
  userId = new UserService(db).create({ name: "Owner A", pin: "2468", role: "owner" }).id;
  shiftId = new ShiftService(db).open(userId, 0).id;
});

const cash = (n = 1_000_000) => [{ method: "cash" as const, amountMinor: n }];

/** Item A in sizes S and L with 10 in stock at cost 100 each. */
function sized(stock = 10) {
  const a = products.create({ name: "Item A", priceMinor: 500, taxRateBp: 0, trackStock: true });
  const v = new VariantService(db);
  const s = v.save({ productId: a.id, axes: [{ axis: "Size", value: "S" }], priceMinor: 400 });
  const l = v.save({ productId: a.id, axes: [{ axis: "Size", value: "L" }], priceMinor: 600 });
  new PurchaseService(db).record({ items: [{ productId: a.id, qty: stock, costMinor: stock * 100 }], paidMinor: 0 });
  return { a, s, l };
}
const of = (a: string, v: string | null) => (db.prepare("SELECT COALESCE(SUM(qty_delta),0) q FROM stock_movements WHERE product_id = ? AND variant_id IS ?").get(a, v) as { q: number }).q;
const total = (a: string) => inv.stockOf(a);

describe("turning it on and off", () => {
  it("gives each version its share, keeps the total, and leaves the rest unassigned", () => {
    const { a, s, l } = sized(10);
    const r = vs.enable(a.id, [{ variantId: s.id, qty: 4 }, { variantId: l.id, qty: 3 }]);
    expect(r).toMatchObject({ on: true, total: 10, unassigned: 3 });
    expect(r.variants.map((x) => [x.name, x.stock])).toEqual([["S", 4], ["L", 3]]);
    expect(total(a.id)).toBe(10);
    expect(inv.stockLevels()[a.id]).toBe(10);
  });
  it("refuses bad allocations, a recipe item, an untracked item and a second enable", () => {
    const { a, s, l } = sized(10);
    expect(() => vs.enable(a.id, [{ variantId: s.id, qty: 11 }])).toThrow(/has 10 in stock, not 11/);
    expect(() => vs.enable(a.id, [{ variantId: s.id, qty: -1 }])).toThrow(/zero or more/);
    expect(() => vs.enable(a.id, [{ variantId: s.id, qty: 1 }, { variantId: s.id, qty: 1 }])).toThrow(/twice/);
    const other = products.create({ name: "Item B", priceMinor: 1, trackStock: true });
    const ov = new VariantService(db).save({ productId: other.id, axes: [{ axis: "Size", value: "S" }], priceMinor: 1 });
    expect(() => vs.enable(a.id, [{ variantId: ov.id, qty: 1 }])).toThrow(/does not belong/);
    const plain = products.create({ name: "Item C", priceMinor: 1, trackStock: false });
    new VariantService(db).save({ productId: plain.id, axes: [{ axis: "Size", value: "S" }], priceMinor: 1 });
    expect(() => vs.enable(plain.id, [])).toThrow(/does not track stock/);
    vs.enable(a.id, [{ variantId: l.id, qty: 10 }]);
    expect(() => vs.enable(a.id, [])).toThrow(/already/);
  });
  it("turning it off puts every version back into one stock", () => {
    const { a, s, l } = sized(10);
    vs.enable(a.id, [{ variantId: s.id, qty: 4 }, { variantId: l.id, qty: 6 }]);
    const r = vs.disable(a.id);
    expect(r).toMatchObject({ on: false, total: 10 });
    expect(of(a.id, null)).toBe(10);
    expect(of(a.id, s.id)).toBe(0);
  });
});

describe("selling", () => {
  it("takes stock from the version sold only, and refuses when that version is short even if another has plenty", () => {
    const { a, s, l } = sized(10);
    vs.enable(a.id, [{ variantId: s.id, qty: 2 }, { variantId: l.id, qty: 8 }]);
    sales.checkout({ userId, shiftId, lines: [{ productId: a.id, variantId: l.id, qty: 3 }], payments: cash() });
    expect([of(a.id, s.id), of(a.id, l.id), total(a.id)]).toEqual([2, 5, 7]);
    expect(() => sales.checkout({ userId, shiftId, lines: [{ productId: a.id, variantId: s.id, qty: 3 }], payments: cash() })).toThrow(/Not enough stock for Item A \(S\) \(have 2 \w+, need 3 \w+\)/);
    expect([of(a.id, s.id), of(a.id, l.id)]).toEqual([2, 5]);
  });
  it("checks two lines of the same version together, and different versions separately", () => {
    const { a, s, l } = sized(10);
    vs.enable(a.id, [{ variantId: s.id, qty: 3 }, { variantId: l.id, qty: 3 }]);
    expect(() => sales.checkout({ userId, shiftId, lines: [{ productId: a.id, variantId: s.id, qty: 2 }, { productId: a.id, variantId: s.id, qty: 2 }], payments: cash() })).toThrow(/Item A \(S\)/);
    const ok = sales.checkout({ userId, shiftId, lines: [{ productId: a.id, variantId: s.id, qty: 3 }, { productId: a.id, variantId: l.id, qty: 3 }], payments: cash() });
    expect(ok.items).toHaveLength(2);
    expect([of(a.id, s.id), of(a.id, l.id)]).toEqual([0, 0]);
  });
  it("the unassigned stock cannot be sold", () => {
    const { a, s, l } = sized(10);
    vs.enable(a.id, [{ variantId: s.id, qty: 1 }]);
    expect(() => sales.checkout({ userId, shiftId, lines: [{ productId: a.id, variantId: l.id, qty: 1 }], payments: cash() })).toThrow(/Not enough stock for Item A \(L\)/);
  });
  it("an item that shares one stock behaves exactly as before", () => {
    const { a, s, l } = sized(10);
    sales.checkout({ userId, shiftId, lines: [{ productId: a.id, variantId: s.id, qty: 6 }, { productId: a.id, variantId: l.id, qty: 4 }], payments: cash() });
    expect(total(a.id)).toBe(0);
    expect(db.prepare("SELECT COUNT(*) n FROM stock_movements WHERE variant_id IS NOT NULL").get()).toEqual({ n: 0 });
  });
  it("cost of goods stays the item's average cost", () => {
    const { a, s, l } = sized(10);
    vs.enable(a.id, [{ variantId: s.id, qty: 5 }, { variantId: l.id, qty: 5 }]);
    const sale = sales.checkout({ userId, shiftId, lines: [{ productId: a.id, variantId: l.id, qty: 2 }], payments: cash() });
    expect(db.prepare("SELECT cogs_minor c FROM sale_items WHERE id = ?").get(sale.items[0]!.id)).toEqual({ c: 200 });
  });
});

describe("refund and void return stock to the same version", () => {
  it("a partial then the rest of a refund, and a void", () => {
    const { a, s, l } = sized(10);
    vs.enable(a.id, [{ variantId: s.id, qty: 5 }, { variantId: l.id, qty: 5 }]);
    const sale = sales.checkout({ userId, shiftId, lines: [{ productId: a.id, variantId: l.id, qty: 4 }], payments: cash() });
    const ctx = { userId, userName: "Owner A", shiftId };
    const refunds = new RefundService(db);
    refunds.refund({ saleId: sale.id, lines: [{ saleItemId: sale.items[0]!.id, qty: 1 }], reason: "r", restock: true, method: "cash" }, ctx);
    expect([of(a.id, s.id), of(a.id, l.id)]).toEqual([5, 2]);
    refunds.refund({ saleId: sale.id, lines: [{ saleItemId: sale.items[0]!.id, qty: 1 }], reason: "r", restock: false, method: "cash" }, ctx);
    expect(of(a.id, l.id)).toBe(2);
    const second = sales.checkout({ userId, shiftId, lines: [{ productId: a.id, variantId: s.id, qty: 2 }], payments: cash() });
    sales.voidSale(second.id, "mistake");
    expect([of(a.id, s.id), of(a.id, l.id)]).toEqual([5, 2]);
  });
});

describe("adjusting and buying", () => {
  it("a movement must name a version for an item that keeps stock per version, and may not for one that does not", () => {
    const { a, s, l } = sized(10);
    expect(() => inv.adjust(a.id, 1, "found", undefined, undefined, s.id)).toThrow(/does not keep stock per version/);
    vs.enable(a.id, [{ variantId: s.id, qty: 5 }, { variantId: l.id, qty: 5 }]);
    expect(() => inv.adjust(a.id, -1, "waste")).toThrow(/Choose which version of Item A/);
    expect(() => inv.adjust(a.id, -1, "waste", undefined, undefined, "nope")).toThrow(/does not belong/);
    inv.adjust(a.id, -2, "waste", undefined, undefined, s.id);
    expect([of(a.id, s.id), total(a.id)]).toEqual([3, 8]);
    const purchases = new PurchaseService(db);
    expect(() => purchases.record({ items: [{ productId: a.id, qty: 5, costMinor: 500 }], paidMinor: 0 })).toThrow(/Choose which version/);
    purchases.record({ items: [{ productId: a.id, variantId: l.id, qty: 5, costMinor: 500 }], paidMinor: 0 });
    expect([of(a.id, l.id), total(a.id)]).toEqual([10, 13]);
    expect(db.prepare("SELECT COUNT(*) n FROM purchases").get()).toEqual({ n: 2 }); // the refused one saved nothing
  });
});

describe("deals", () => {
  it("take stock from each chosen part, in the part's own version when the choice names one", () => {
    const { a, s, l } = sized(10);
    vs.enable(a.id, [{ variantId: s.id, qty: 5 }, { variantId: l.id, qty: 5 }]);
    const d = products.create({ name: "Item D", priceMinor: 200, taxRateBp: 0, trackStock: true });
    new PurchaseService(db).record({ items: [{ productId: d.id, qty: 20, costMinor: 2_000 }], paidMinor: 0 });
    const deal = products.create({ name: "Deal A", priceMinor: 900, taxRateBp: 0, trackStock: false });
    const saved = new BundleService(db).save(deal.id, { slots: [
      { name: "Main", choices: [{ productId: a.id, variantId: l.id, isDefault: true }] },
      { name: "Drink", qty: 2, choices: [{ productId: d.id, isDefault: true }] },
    ] });
    const sale = sales.checkout({ userId, shiftId, lines: [{ productId: deal.id, qty: 3 }], payments: cash() });
    expect([of(a.id, l.id), of(a.id, s.id), total(d.id)]).toEqual([2, 5, 14]);
    expect(sale.items[0]!.components.map((c) => [c.name, c.qty])).toEqual([["Item A", 3], ["Item D", 6]]);
    // the part running out in that version stops the deal
    expect(() => sales.checkout({ userId, shiftId, lines: [{ productId: deal.id, qty: 3 }], payments: cash() })).toThrow(/Not enough stock for Item A \(L\)/);
    // a partial refund of the deal returns the parts pro rata, to the same version
    new RefundService(db).refund({ saleId: sale.id, lines: [{ saleItemId: sale.items[0]!.id, qty: 1 }], reason: "r", restock: true, method: "cash" }, { userId, userName: "Owner A", shiftId });
    expect([of(a.id, l.id), total(d.id)]).toEqual([3, 16]);
  });
});

describe("the POS catalogue", () => {
  it("shows each version's own stock only for items that keep stock per version", () => {
    const { a, s, l } = sized(10);
    const before = loadPosCatalog(db).items.find((i) => i.id === a.id)!;
    expect(before.variantStock).toBe(false);
    expect(before.variants.map((x) => x.stock)).toEqual([null, null]);
    const byName = (i: typeof before) => Object.fromEntries(i.variants.map((x) => [x.name, x.stock]));
    vs.enable(a.id, [{ variantId: s.id, qty: 4 }, { variantId: l.id, qty: 6 }]);
    const after = loadPosCatalog(db).items.find((i) => i.id === a.id)!;
    expect(after).toMatchObject({ variantStock: true, stock: 10 });
    expect(byName(after)).toEqual({ S: 4, L: 6 });
  });
});
