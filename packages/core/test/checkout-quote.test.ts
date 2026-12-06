import { beforeEach, describe, expect, it } from "vitest";
import {
  InventoryService, OptionService, OrderService, ProductService, QuoteError, RefundService, SaleService, ShiftService, UserService, VariantService, openDatabase, type Db,
} from "../src/index.js";

let db: Db;
let products: ProductService;
let sales: SaleService;
let options: OptionService;
let variants: VariantService;
let shiftId: string;
let userId: string;

beforeEach(() => {
  db = openDatabase(":memory:");
  products = new ProductService(db);
  sales = new SaleService(db, "T1");
  options = new OptionService(db);
  variants = new VariantService(db);
  userId = new UserService(db).create({ name: "Owner A", pin: "2468", role: "owner" }).id;
  shiftId = new ShiftService(db).open(userId, 0).id;
});

const cash = (n: number) => [{ method: "cash" as const, amountMinor: n }];
const sale = (lines: Parameters<SaleService["checkout"]>[0]["lines"], pay = 1_000_000, extra: Record<string, unknown> = {}) =>
  sales.checkout({ lines, payments: cash(pay), shiftId, userId, ...extra });
const item = (name: string, priceMinor: number, extra: Record<string, unknown> = {}) => products.create({ name, priceMinor, taxRateBp: 1_000, trackStock: false, ...extra }).id;
const count = (table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
const codeOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(QuoteError);
    return (e as QuoteError).code;
  }
  return null;
};

describe("checkout prices lines on the server", () => {
  it("sells a plain item at the catalogue price, as before, and keeps how the price was built", () => {
    const a = item("Item A", 1_000);
    const s = sale([{ productId: a, qty: 2 }]);
    expect(s).toMatchObject({ subtotalMinor: 2_000, taxMinor: 200, totalMinor: 2_200 });
    expect(s.items[0]).toMatchObject({ name: "Item A", unitPriceMinor: 1_000, variantId: null, variantName: null, options: [] });
    expect(s.items[0]!.pricing).toEqual({ unitBaseMinor: 1_000, optionsPerUnitMinor: 0, quotedUnitPriceMinor: 1_000, soldUnitPriceMinor: 1_000, override: null });
  });

  it("needs a variant for an item that has variants and sells at that variant's price", () => {
    const a = item("Item A", 1_000);
    const s1 = variants.save({ productId: a, axes: [{ axis: "Size", value: "S" }], priceMinor: 1_200 });
    variants.save({ productId: a, axes: [{ axis: "Size", value: "M" }], priceMinor: 1_500 });
    expect(codeOf(() => sale([{ productId: a, qty: 1 }]))).toBe("VARIANT_REQUIRED");
    expect(codeOf(() => sale([{ productId: a, qty: 1, variantId: "nope" }]))).toBe("VARIANT_NOT_FOUND");
    const s = sale([{ productId: a, qty: 1, variantId: s1.id }]);
    expect(s.items[0]).toMatchObject({ name: "Item A (S)", unitPriceMinor: 1_200, variantId: s1.id, variantName: "S" });
    expect(s.totalMinor).toBe(1_320);
    // an item without variants refuses one
    const b = item("Item B", 500);
    expect(codeOf(() => sale([{ productId: b, qty: 1, variantId: s1.id }]))).toBe("VARIANT_NOT_ALLOWED");
  });

  it("adds the chosen options to the price and keeps them with the line", () => {
    const a = item("Item A", 1_000);
    const g = options.save({ name: "Size", mode: "single", required: true, values: [{ name: "Small" }, { name: "Large", priceDeltaMinor: 300 }] });
    const x = options.save({ name: "Extras", mode: "multiple", maxSelect: 2, values: [{ name: "Extra A", priceDeltaMinor: 100 }] });
    options.setItemGroups(a, [g.id, x.id]);
    const large = g.values.find((v) => v.name === "Large")!;
    const extra = x.values[0]!;
    expect(codeOf(() => sale([{ productId: a, qty: 1 }]))).toBe("OPTION_REQUIRED");
    expect(codeOf(() => sale([{ productId: a, qty: 1, options: [{ groupId: g.id, valueId: large.id }, { groupId: x.id, valueId: extra.id, qty: 3 }] }]))).toBe("OPTION_MAX");
    expect(count("sales")).toBe(0);
    const s = sale([{ productId: a, qty: 2, options: [{ groupId: g.id, valueId: large.id }, { groupId: x.id, valueId: extra.id, qty: 2 }] }]);
    expect(s.items[0]).toMatchObject({ name: "Item A + Large, Extra A x 2", unitPriceMinor: 1_500, totalMinor: 3_300 });
    expect(s.items[0]!.options).toEqual([
      { groupId: g.id, group: "Size", valueId: large.id, name: "Large", priceDeltaMinor: 300, qty: 1 },
      { groupId: x.id, group: "Extras", valueId: extra.id, name: "Extra A", priceDeltaMinor: 100, qty: 2 },
    ]);
    expect(s.items[0]!.pricing).toMatchObject({ unitBaseMinor: 1_000, optionsPerUnitMinor: 500, quotedUnitPriceMinor: 1_500 });
    expect(sales.get(s.id)!.items[0]).toEqual(s.items[0]); // read back from the database the same
  });

  it("refuses a stale screen price with PRICE_MISMATCH and saves nothing", () => {
    const a = item("Item A", 1_000);
    const before = { sales: count("sales"), payments: count("payments"), items: count("sale_items") };
    expect(sale([{ productId: a, qty: 1, unitPriceMinor: 1_000 }]).totalMinor).toBe(1_100); // the screen was right
    products.update(a, { priceMinor: 1_200 });
    expect(codeOf(() => sale([{ productId: a, qty: 1, unitPriceMinor: 1_000 }]))).toBe("PRICE_MISMATCH");
    expect(() => sale([{ productId: a, qty: 1, unitPriceMinor: 1_000 }])).toThrow(/^PRICE_MISMATCH: /);
    expect({ sales: count("sales"), payments: count("payments"), items: count("sale_items") }).toEqual({ sales: before.sales + 1, payments: before.payments + 1, items: before.items + 1 });
    // a wrong price is a mismatch even when an override is allowed: an override has to be said out loud
    expect(codeOf(() => sale([{ productId: a, qty: 1, unitPriceMinor: 5 }], 1_000_000, { allowPriceOverride: true }))).toBe("PRICE_MISMATCH");
  });

  it("changes a price only with permission and a reason, and records it", () => {
    const a = item("Item A", 1_000);
    const line = (reason: string) => ({ productId: a, qty: 1, priceOverride: { unitPriceMinor: 800, reason } });
    expect(codeOf(() => sale([line("manager agreed")]))).toBe("PRICE_OVERRIDE_NOT_ALLOWED");
    expect(() => sale([line("  ")], 1_000_000, { allowPriceOverride: true })).toThrow(/Say why the price/);
    expect(() => sale([line("x".repeat(201))], 1_000_000, { allowPriceOverride: true })).toThrow(/at most 200/);
    expect(() => sale([{ productId: a, qty: 1, priceOverride: { unitPriceMinor: -1, reason: "r" } }], 1_000_000, { allowPriceOverride: true })).toThrow(/non-negative/);
    expect(count("sales")).toBe(0);
    const s = sale([line("manager agreed")], 1_000_000, { allowPriceOverride: true });
    expect(s.items[0]).toMatchObject({ unitPriceMinor: 800, totalMinor: 880 });
    expect(s.totalMinor).toBe(880);
    expect(s.items[0]!.pricing).toEqual({ unitBaseMinor: 1_000, optionsPerUnitMinor: 0, quotedUnitPriceMinor: 1_000, soldUnitPriceMinor: 800, override: { reason: "manager agreed", trusted: false } });
    // an "override" to the same price changes nothing and is not recorded as one
    expect(sale([{ productId: a, qty: 1, priceOverride: { unitPriceMinor: 1_000, reason: "same" } }], 1_000_000, { allowPriceOverride: true }).items[0]!.pricing!.override).toBeNull();
  });

  it("lets Tillbase's own code override without a reason, only when it says it is trusted", () => {
    const a = item("Item A", 1_000);
    const l = { productId: a, qty: 1, priceOverride: { unitPriceMinor: 1_250, reason: "" } };
    expect(() => sale([l], 1_000_000, { allowPriceOverride: true })).toThrow(/Say why/);
    const s = sale([l], 1_000_000, { trustedPrices: true });
    expect(s.items[0]!.pricing!.override).toEqual({ reason: null, trusted: true });
    expect(s.items[0]!.unitPriceMinor).toBe(1_250);
  });

  it("refuses items that are not on sale, and keeps the discount rules working with variants", () => {
    const a = item("Item A", 1_000);
    const v = variants.save({ productId: a, axes: [{ axis: "Size", value: "S" }], priceMinor: 2_000 });
    db.prepare("UPDATE products SET available = 0 WHERE id = ?").run(a);
    expect(codeOf(() => sale([{ productId: a, qty: 1, variantId: v.id }]))).toBe("ITEM_NOT_AVAILABLE");
    db.prepare("UPDATE products SET available = 1 WHERE id = ?").run(a);
    variants.setActive(v.id, false);
    expect(codeOf(() => sale([{ productId: a, qty: 1, variantId: v.id }]))).toBe("VARIANT_NOT_ALLOWED"); // no active variant left: the item is plain again
    variants.setActive(v.id, true);
    const s = sale([{ productId: a, qty: 1, variantId: v.id, discountMinor: 500 }]);
    expect(s).toMatchObject({ subtotalMinor: 2_000, discountMinor: 500, taxMinor: 150, totalMinor: 1_650 });
    expect(() => sale([{ productId: a, qty: 1, variantId: v.id, discountMinor: 2_001 }])).toThrow();
  });

  it("uses stock of the item for every variant, and a repeated request still sells once", () => {
    const a = products.create({ name: "Item A", priceMinor: 1_000, taxRateBp: 0 }).id;
    new InventoryService(db).adjust(a, 10, "opening");
    const v = variants.save({ productId: a, axes: [{ axis: "Size", value: "S" }], priceMinor: 1_000 });
    const l = [{ productId: a, qty: 2, variantId: v.id }];
    const first = sale(l, 5_000, { requestId: "req-quote-0001" });
    const again = sale(l, 5_000, { requestId: "req-quote-0001" });
    expect(again.id).toBe(first.id);
    expect(count("sales")).toBe(1);
    expect(new InventoryService(db).stockOf(a)).toBe(8);
  });

  it("refunds a variant line exactly like any other line", () => {
    const a = item("Item A", 1_000);
    const v = variants.save({ productId: a, axes: [{ axis: "Size", value: "S" }], priceMinor: 1_000 });
    const s = sale([{ productId: a, qty: 3, variantId: v.id }]);
    const r = new RefundService(db).refund({ saleId: s.id, lines: [{ saleItemId: s.items[0]!.id, qty: 1 }], reason: "r", restock: false, method: "cash" }, { userId, userName: "Owner A", shiftId });
    expect(r.amountMinor).toBe(1_100);
  });
});

describe("orders keep the choices until they are paid", () => {
  it("prices variant and option items on the order and charges add-ons on top, recording them as trusted overrides", () => {
    const orders = new OrderService(db, "T1");
    const a = item("Item A", 1_000);
    const v = variants.save({ productId: a, axes: [{ axis: "Size", value: "L" }], priceMinor: 1_500 });
    const g = options.save({ name: "Extras", mode: "multiple", values: [{ name: "Extra A", priceDeltaMinor: 100 }] });
    options.setItemGroups(a, [g.id]);
    const mod = orders.addModifier({ name: "Add-on A", priceMinor: 50 });
    const o = orders.create({ type: "takeaway", userId });
    expect(() => orders.addItem(o.id, { productId: a, qty: 1 })).toThrow(/^VARIANT_REQUIRED/);
    const withItem = orders.addItem(o.id, { productId: a, qty: 2, variantId: v.id, options: [{ groupId: g.id, valueId: g.values[0]!.id }], modifierIds: [mod.id] });
    expect(withItem.items[0]).toMatchObject({ variantId: v.id, variantName: "L", unitPriceMinor: 1_600, lineMinor: 3_300 });
    // the screen price of a variant changes: the order follows the catalogue, as it always has
    variants.save({ id: v.id, productId: a, axes: [{ axis: "Size", value: "L" }], priceMinor: 1_700 });
    expect(orders.get(o.id)!.items[0]!.unitPriceMinor).toBe(1_800);
    const paid = orders.pay(o.id, { payments: cash(1_000_000), shiftId, userId });
    const line = paid.items[0]!;
    expect(line).toMatchObject({ variantId: v.id, variantName: "L", unitPriceMinor: 1_850 });
    expect(line.options.map((x) => x.name)).toEqual(["Extra A"]);
    expect(line.pricing).toMatchObject({ quotedUnitPriceMinor: 1_800, soldUnitPriceMinor: 1_850, override: { trusted: true } });
    expect(paid.subtotalMinor).toBe(3_700);
  });
});
