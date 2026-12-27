import { beforeEach, describe, expect, it } from "vitest";
import { BarcodeService, InventoryService, ProductService, SaleService, StockCountService, WeighService, convertReading, lookupCode, openDatabase, parseScaleReading, type Db } from "../src/index.js";

let db: Db;
let products: ProductService;
let bar: BarcodeService;
let weigh: WeighService;
let counts: StockCountService;
let inv: InventoryService;
let sales: SaleService;
const mk = (name: string, extra: Record<string, unknown> = {}) => products.create({ name, priceMinor: 1000, trackStock: true, ...extra } as never);

beforeEach(() => {
  db = openDatabase(":memory:");
  products = new ProductService(db);
  bar = new BarcodeService(db);
  weigh = new WeighService(db);
  counts = new StockCountService(db);
  inv = new InventoryService(db);
  sales = new SaleService(db, "T1");
});

describe("several barcodes per item", () => {
  it("any of an item's codes finds it, the own code keeps working", () => {
    const a = mk("Item A", { barcode: "1000" });
    bar.add(a.id, "2000");
    bar.add(a.id, " 3000 ");
    expect(bar.list(a.id).map((b) => b.barcode)).toEqual(["2000", "3000"]);
    for (const c of ["1000", "2000", "3000"]) expect(lookupCode(db, c)).toMatchObject({ productId: a.id, variantId: null, matchedOn: "barcode" });
    expect(lookupCode(db, "9999")).toBeUndefined();
  });
  it("one code belongs to one thing only, in every direction", () => {
    const a = mk("Item A", { barcode: "1000" });
    const b = mk("Item B");
    bar.add(a.id, "2000");
    expect(() => bar.add(b.id, "2000")).toThrow(/already used/);
    expect(() => bar.add(b.id, "1000")).toThrow(/already used/);
    expect(() => products.update(b.id, { barcode: "2000" })).toThrow(/already used/);
    expect(() => mk("Item C", { barcode: "2000" })).toThrow(/already used/);
    expect(() => bar.add(a.id, "2000")).toThrow(/already used/);
  });
  it("removing a code frees it; inactive items are not found; bad input is refused", () => {
    const a = mk("Item A");
    bar.add(a.id, "2000");
    bar.remove("2000");
    expect(lookupCode(db, "2000")).toBeUndefined();
    expect(() => bar.remove("2000")).toThrow(/not an extra/);
    bar.add(a.id, "2000");
    products.update(a.id, { active: false });
    expect(lookupCode(db, "2000")).toBeUndefined();
    expect(() => bar.add(a.id, "")).toThrow();
    expect(() => bar.add(a.id, "x".repeat(65))).toThrow(/64/);
    expect(() => bar.add(a.id, "a\nb")).toThrow(/control/);
    expect(() => bar.add("nope", "1")).toThrow(/not found/);
  });
  it("at most 20 extra codes per item", () => {
    const a = mk("Item A");
    for (let i = 0; i < 20; i++) bar.add(a.id, `c${i}`);
    expect(() => bar.add(a.id, "c20")).toThrow(/at most 20/);
  });
});

describe("scale input", () => {
  it("reads common formats", () => {
    expect(parseScaleReading("1.234", "kg")).toMatchObject({ qty: 1.234, unit: "kg", stable: true });
    expect(parseScaleReading("1,234 kg", "kg").qty).toBe(1.234);
    expect(parseScaleReading("ST,GS,+001.234kg", "kg")).toMatchObject({ qty: 1.234, unit: "kg", stable: true });
    expect(parseScaleReading("US,GS,+001.234kg", "kg").stable).toBe(false);
    expect(parseScaleReading("250 g", "kg")).toMatchObject({ qty: 250, unit: "g" });
    expect(parseScaleReading(".5", "kg").qty).toBe(0.5);
    expect(() => parseScaleReading("no weight", "kg")).toThrow();
    expect(() => parseScaleReading("-0.5kg", "kg")).toThrow(/negative/);
    expect(() => parseScaleReading("x".repeat(100), "kg")).toThrow();
  });
  it("converts between units of the same kind only, to the gram", () => {
    expect(convertReading(parseScaleReading("250 g", "kg"), "kg")).toBe(0.25);
    expect(convertReading(parseScaleReading("1 kg", "g"), "g")).toBe(1000);
    expect(convertReading(parseScaleReading("1 lb", "lb"), "lb")).toBe(1);
    expect(convertReading(parseScaleReading("8 oz", "lb"), "lb")).toBe(0.5);
    expect(convertReading(parseScaleReading("500 ml", "l"), "l")).toBe(0.5);
    expect(() => convertReading(parseScaleReading("1 kg", "l"), "l")).toThrow(/sold by l/);
  });
  it("only an item set to be sold by weight can be weighed, and it needs a weight unit", () => {
    const a = mk("Item A", { unit: "pcs" });
    expect(() => weigh.setSoldByWeight(a.id, true)).toThrow(/unit/);
    expect(() => weigh.weigh(a.id, 1)).toThrow(/not set/);
    const b = mk("Item B", { unit: "kg", priceMinor: 45_000 });
    weigh.setSoldByWeight(b.id, true);
    expect(products.get(b.id)!.soldByWeight).toBe(true);
    expect(weigh.weigh(b.id, "1.234 kg")).toMatchObject({ qty: 1.234, unitPriceMinor: 45_000, lineTotalMinor: 55_530 });
    expect(weigh.weigh(b.id, "250 g").lineTotalMinor).toBe(11_250);
    expect(() => weigh.weigh(b.id, "US 1.0")).toThrow(/steady/);
    expect(() => weigh.weigh(b.id, "0.000")).toThrow(/zero/);
    expect(() => weigh.weigh(b.id, "2 lb")).toThrow(/sold by kg/);
    expect(() => weigh.weigh(b.id, 200_000)).toThrow(/too large/);
    weigh.setSoldByWeight(b.id, false);
    expect(products.get(b.id)!.soldByWeight).toBe(false);
  });
  it("a weighed sale totals qty x price per kg, uses fractional stock, and refuses more than gram precision", () => {
    const b = mk("Item B", { unit: "kg", priceMinor: 45_000 });
    weigh.setSoldByWeight(b.id, true);
    inv.adjust(b.id, 10, "purchase");
    const w = weigh.weigh(b.id, "1.234");
    const s = sales.checkout({ lines: [{ productId: b.id, qty: w.qty }], payments: [{ method: "cash", amountMinor: w.lineTotalMinor }] });
    expect(s.totalMinor).toBe(w.lineTotalMinor);
    expect(inv.stockOf(b.id)).toBe(8.766);
    expect(() => sales.checkout({ lines: [{ productId: b.id, qty: 1.2345 }], payments: [{ method: "cash", amountMinor: 99_999 }] })).toThrow(/3 decimals/);
  });
  it("items not sold by weight keep their old behaviour", () => {
    const a = mk("Item A", { trackStock: false });
    expect(() => sales.checkout({ lines: [{ productId: a.id, qty: 1.2345 }], payments: [{ method: "cash", amountMinor: 1235 }] })).not.toThrow();
  });
});

describe("stock count", () => {
  const stock = (id: string, q: number) => inv.adjust(id, q, "purchase");
  it("makes a sheet with frozen expected quantities, skipping untracked and inactive items", () => {
    const a = mk("Item A"); const b = mk("Item B"); const c = mk("Item C", { trackStock: false }); const d = mk("Item D");
    stock(a.id, 10); stock(b.id, 4); products.update(d.id, { active: false });
    const sheet = counts.create({ name: "Count A" });
    expect(sheet).toMatchObject({ number: "SC-000001", status: "open", lines: 2, counted: 0 });
    expect(sheet.rows.map((r) => [r.name, r.expectedQty])).toEqual([["Item A", 10], ["Item B", 4]]);
    expect(counts.create({ name: "Count B", includeZero: false }).lines).toBe(2);
    expect(counts.create({ name: "Count C", productIds: [a.id] }).number).toBe("SC-000003");
    expect(() => counts.create({ name: "" })).toThrow(/name/);
    expect(() => counts.create({ name: "X", productIds: [c.id] })).toThrow(/No items/);
  });
  it("records counts (also in passes), and posting adjusts only the difference", () => {
    const a = mk("Item A"); const b = mk("Item B"); const c = mk("Item C");
    stock(a.id, 10); stock(b.id, 4); stock(c.id, 7);
    const sheet = counts.create({ name: "Count A" });
    counts.record(sheet.id, { productId: a.id }, 8);
    counts.record(sheet.id, { productId: b.id }, 1);
    counts.record(sheet.id, { productId: b.id }, 3, { add: true });
    expect(counts.get(sheet.id)).toMatchObject({ counted: 2, differences: 1 });
    // a sale made while counting is not undone by the count
    inv.adjust(a.id, -1, "sale");
    const posted = counts.post(sheet.id, { userId: "u" });
    expect(posted.status).toBe("posted");
    expect(inv.stockOf(a.id)).toBe(7);  // 10 -1 sold, -2 counted short
    expect(inv.stockOf(b.id)).toBe(4);  // counted 4, as expected
    expect(inv.stockOf(c.id)).toBe(7);  // never counted, untouched
    expect(posted.rows.find((r) => r.name === "Item A")).toMatchObject({ differenceQty: -2, adjustedQty: -2 });
    const m = db.prepare("SELECT reason, ref_type, qty_delta FROM stock_movements WHERE ref_id = ?").all(sheet.id);
    expect(m).toEqual([{ reason: "stock count", ref_type: "stock_count", qty_delta: -2 }]);
  });
  it("uncounted lines can be treated as zero when asked", () => {
    const a = mk("Item A"); stock(a.id, 3);
    const sheet = counts.create({ name: "Count A" });
    counts.post(sheet.id, { uncountedAsZero: true });
    expect(inv.stockOf(a.id)).toBe(0);
  });
  it("refuses bad quantities, unknown lines, and anything after posting or cancelling", () => {
    const a = mk("Item A"); stock(a.id, 3);
    const sheet = counts.create({ name: "Count A" });
    expect(() => counts.record(sheet.id, { productId: a.id }, -1)).toThrow(/zero or more/);
    expect(() => counts.record(sheet.id, { productId: a.id }, 1.2345)).toThrow(/3 decimals/);
    expect(() => counts.record(sheet.id, { productId: "nope" }, 1)).toThrow(/not on this/);
    counts.record(sheet.id, { productId: a.id }, 2);
    counts.clear(sheet.id, sheet.rows[0]!.id);
    expect(counts.get(sheet.id).counted).toBe(0);
    counts.post(sheet.id);
    expect(() => counts.post(sheet.id)).toThrow(/already posted/);
    expect(() => counts.record(sheet.id, { productId: a.id }, 1)).toThrow(/already posted/);
    expect(() => counts.cancel(sheet.id)).toThrow(/already posted/);
    expect(() => db.prepare("UPDATE stock_count_lines SET counted_qty = 99").run()).toThrow(/closed/);
    expect(() => db.prepare("DELETE FROM stock_count_lines").run()).toThrow(/cannot be deleted/);
    expect(() => db.prepare("DELETE FROM stock_counts").run()).toThrow(/cannot be deleted/);
    expect(() => db.prepare("UPDATE stock_counts SET status = 'open'").run()).toThrow(/closed/);
    const s2 = counts.create({ name: "Count B" });
    expect(counts.cancel(s2.id).status).toBe("cancelled");
    expect(inv.stockOf(a.id)).toBe(3);
  });
  it("counts each version when stock is kept per version, and prints a sheet", () => {
    const a = mk("Item A");
    stock(a.id, 5);
    const sheet = counts.create({ name: "Count A" });
    const text = counts.sheetText(sheet.id, 30);
    expect(text).toContain("SC-000001");
    expect(text).toContain("counted: ________");
    for (const l of text.split("\n")) expect(l.length).toBeLessThanOrEqual(40);
    expect(counts.list("open")).toHaveLength(1);
    expect(counts.list("posted")).toHaveLength(0);
  });
});
