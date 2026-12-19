import { beforeEach, describe, expect, it } from "vitest";
import { InventoryService, ProductService, PurchaseOrderService, PurchaseService, UserService, VariantService, VariantStockService, openDatabase, type Db } from "../src/index.js";

let db: Db;
let po: PurchaseOrderService;
let inv: InventoryService;
let item: string;
let plain: string;
let s: string;
let l: string;
let userId: string;

beforeEach(() => {
  db = openDatabase(":memory:");
  po = new PurchaseOrderService(db);
  inv = new InventoryService(db);
  userId = new UserService(db).create({ name: "Owner A", pin: "2468", role: "owner" }).id;
  const products = new ProductService(db);
  const a = products.create({ name: "Item A", priceMinor: 500, taxRateBp: 0, trackStock: true });
  item = a.id;
  const v = new VariantService(db);
  s = v.save({ productId: a.id, axes: [{ axis: "Size", value: "S" }], priceMinor: 400 }).id;
  l = v.save({ productId: a.id, axes: [{ axis: "Size", value: "L" }], priceMinor: 600 }).id;
  new PurchaseService(db).record({ items: [{ productId: a.id, qty: 4, costMinor: 400 }] });
  new VariantStockService(db).enable(a.id, [{ variantId: s, qty: 2 }, { variantId: l, qty: 2 }]);
  plain = products.create({ name: "Item B", priceMinor: 300, taxRateBp: 0, trackStock: true }).id;
});

const of = (v: string | null) => (db.prepare("SELECT COALESCE(SUM(qty_delta),0) q FROM stock_movements WHERE product_id = ? AND variant_id IS ?").get(item, v) as { q: number }).q;
const order = () => po.create({ supplier: "Supplier A", lines: [{ productId: item, qty: 10, unitCostMinor: 100 }, { productId: plain, qty: 5, unitCostMinor: 50 }], userId });

describe("receiving a supplier order for an item that keeps stock per version", () => {
  it("marks such a line, and books each version's share of the delivery", () => {
    const o = order();
    expect(o.lines.map((x) => [x.name, x.variantStock])).toEqual([["Item A", true], ["Item B", false]]);
    const done = po.receive(o.id, { userId, lines: [{ lineId: o.lines[0]!.id, qty: 10, versions: [{ variantId: s, qty: 6 }, { variantId: l, qty: 4 }] }, { lineId: o.lines[1]!.id, qty: 5 }] });
    expect(done.status).toBe("received");
    expect(of(s)).toBe(2 + 6);
    expect(of(l)).toBe(2 + 4);
    expect(of(null)).toBe(0);
    expect(inv.stockOf(item)).toBe(14);
    expect(inv.stockOf(plain)).toBe(5);
    const costs = db.prepare("SELECT variant_id v, value_minor c FROM stock_movements WHERE reason = 'purchase' AND ref_type = 'purchase' AND product_id = ? AND qty_delta > 0 ORDER BY rowid").all(item) as { v: string | null; c: number }[];
    expect(costs.filter((x) => x.v).map((x) => x.c)).toEqual([600, 400]);
  });
  it("shares an awkward cost in whole minor units that add up to the line", () => {
    const o = order();
    const lineId = o.lines[0]!.id;
    po.receive(o.id, { userId, lines: [{ lineId, qty: 3, costMinor: 100, versions: [{ variantId: s, qty: 1 }, { variantId: l, qty: 2 }] }] });
    const parts = db.prepare("SELECT value_minor c FROM stock_movements WHERE ref_type = 'purchase' AND variant_id IN (?, ?) AND qty_delta > 0 ORDER BY rowid").pluck().all(s, l) as number[];
    expect(parts.slice(-2)).toEqual([33, 67]);
    expect(parts.slice(-2).reduce((a, b) => a + b, 0)).toBe(100);
    expect(new PurchaseService(db).list()[0]!.totalMinor).toBe(100);
  });
  it("accepts partial deliveries, each split on its own", () => {
    const o = order();
    const id = o.lines[0]!.id;
    po.receive(o.id, { userId, lines: [{ lineId: id, qty: 4, versions: [{ variantId: s, qty: 4 }] }] });
    const second = po.receive(o.id, { userId, lines: [{ lineId: id, qty: 6, versions: [{ variantId: l, qty: 6 }] }] });
    expect(second.lines[0]).toMatchObject({ qtyReceived: 10, qtyRemaining: 0 });
    expect([of(s), of(l)]).toEqual([6, 8]);
  });
  it("refuses a delivery that does not name the versions, adds up wrongly, repeats one, or names another item's", () => {
    const o = order();
    const id = o.lines[0]!.id;
    const other = new VariantService(db).save({ productId: plain, axes: [{ axis: "Size", value: "S" }], priceMinor: 300 }).id;
    expect(() => po.receive(o.id, { userId, lines: [{ lineId: id, qty: 4 }] })).toThrow(/Say how much of each version/);
    expect(() => po.receive(o.id, { userId, lines: [{ lineId: id, qty: 4, versions: [{ variantId: s, qty: 3 }] }] })).toThrow(/add up to 3 pc, but 4 pc arrived|add up to 3/);
    expect(() => po.receive(o.id, { userId, lines: [{ lineId: id, qty: 4, versions: [{ variantId: s, qty: 2 }, { variantId: s, qty: 2 }] }] })).toThrow(/once/);
    expect(() => po.receive(o.id, { userId, lines: [{ lineId: id, qty: 4, versions: [{ variantId: other, qty: 4 }] }] })).toThrow(/does not belong/);
    expect(() => po.receive(o.id, { userId, lines: [{ lineId: id, qty: 4, versions: [{ variantId: s, qty: 0 }, { variantId: l, qty: 4 }] }] })).toThrow(/greater than zero/);
    // nothing was booked by any of the refusals
    expect(inv.stockOf(item)).toBe(4);
    expect(po.get(o.id)!.lines[0]!.qtyReceived).toBe(0);
    expect(db.prepare("SELECT COUNT(*) n FROM purchases WHERE reference = ?").get(o.code)).toEqual({ n: 0 });
  });
  it("refuses versions for an item that does not keep stock per version, and one bad line rolls the whole delivery back", () => {
    const o = order();
    expect(() => po.receive(o.id, { userId, lines: [{ lineId: o.lines[1]!.id, qty: 5, versions: [{ variantId: s, qty: 5 }] }] })).toThrow(/does not keep stock per version/);
    expect(() => po.receive(o.id, { userId, lines: [{ lineId: o.lines[1]!.id, qty: 5 }, { lineId: o.lines[0]!.id, qty: 10 }] })).toThrow(/Say how much/);
    expect(inv.stockOf(plain)).toBe(0);
  });
  it("receiveAll takes the split per line, and says what is missing otherwise", () => {
    const o = order();
    expect(() => po.receiveAll(o.id)).toThrow(/Say how much of each version/);
    const done = po.receiveAll(o.id, { userId, versions: { [o.lines[0]!.id]: [{ variantId: s, qty: 10 }] } });
    expect(done.status).toBe("received");
    expect(of(s)).toBe(12);
  });
  it("leaves orders for items without per-version stock exactly as before", () => {
    const o = po.create({ supplier: "Supplier A", lines: [{ productId: plain, qty: 2, unitCostMinor: 50 }], userId });
    expect(po.receiveAll(o.id, { userId }).status).toBe("received");
    expect(inv.stockOf(plain)).toBe(2);
  });
});
