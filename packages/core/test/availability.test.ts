import { beforeEach, describe, expect, it } from "vitest";
import { AvailabilityService, BundleService, OrderService, ProductService, SaleService, ShiftService, UserService, VariantService, loadPosCatalog, loadQuoteContext, openDatabase, quote, type Db } from "../src/index.js";

let db: Db;
let products: ProductService;
let av: AvailabilityService;
let userId: string;
let shiftId: string;

beforeEach(() => {
  db = openDatabase(":memory:");
  products = new ProductService(db);
  av = new AvailabilityService(db);
  userId = new UserService(db).create({ name: "Owner A", pin: "2468", role: "owner" }).id;
  shiftId = new ShiftService(db).open(userId, 0).id;
});

// 2026-12-07 is a Monday. Local time, like the shop's clock.
const at = (day: number, h: number, m = 0) => new Date(2026, 11, 6 + day, h, m); // day 0 = Sunday 2026-12-06
const codeAt = (id: string, when: Date, variantId: string | null = null): string | null => {
  try { quote(loadQuoteContext(db, id, when)!, { variantId, qty: 1, selections: [], discount: null }); return null; }
  catch (e) { return (e as Error).message.split(":")[0]!; }
};
const item = (name = "Item A") => products.create({ name, priceMinor: 500, trackStock: false });

describe("sold-out switch and sold out today", () => {
  it("the switch blocks until turned back on; sold out today ends at midnight shop time", () => {
    const a = item();
    expect(codeAt(a.id, at(1, 10))).toBeNull();
    av.setSoldOut([{ productId: a.id }], true, "today", at(1, 10));
    expect(codeAt(a.id, at(1, 23, 59))).toBe("ITEM_NOT_AVAILABLE");
    expect(codeAt(a.id, at(2, 0, 0))).toBeNull();
    av.setSoldOut([{ productId: a.id }], false, "today", at(1, 12));
    expect(codeAt(a.id, at(1, 13))).toBeNull();
    av.setSoldOut([{ productId: a.id }], true, "until_restocked");
    expect(codeAt(a.id, at(5, 9))).toBe("ITEM_NOT_AVAILABLE");
    av.setSoldOut([{ productId: a.id }], false, "until_restocked");
    expect(codeAt(a.id, at(5, 9))).toBeNull();
  });
  it("the message says why", () => {
    const a = item();
    av.setSoldOut([{ productId: a.id }], true, "today", at(1, 10));
    expect(() => quote(loadQuoteContext(db, a.id, at(1, 11))!, { variantId: null, qty: 1, selections: [], discount: null })).toThrow(/Item A is sold out for today/);
  });
  it("is all or nothing, and reports what changed", () => {
    const a = item("Item A"), b = item("Item B");
    expect(() => av.setSoldOut([{ productId: a.id }, { productId: "nope" }], true)).toThrow(/not found/);
    expect(codeAt(a.id, new Date())).toBeNull();
    expect(av.setSoldOut([{ productId: a.id }, { productId: b.id }], true)).toEqual({ changed: 2, names: ["Item A", "Item B"] });
    expect(av.setSoldOut([{ productId: a.id }, { productId: b.id }], true).changed).toBe(0);
  });
  it("works for one variant without touching the others", () => {
    const a = item();
    const vs = new VariantService(db);
    const s = vs.save({ productId: a.id, axes: [{ axis: "Size", value: "S" }], priceMinor: 400 });
    const l = vs.save({ productId: a.id, axes: [{ axis: "Size", value: "L" }], priceMinor: 600 });
    av.setSoldOut([{ productId: a.id, variantId: l.id }], true, "today", at(1, 10));
    expect(codeAt(a.id, at(1, 11), l.id)).toBe("VARIANT_NOT_AVAILABLE");
    expect(codeAt(a.id, at(1, 11), s.id)).toBeNull();
    expect(codeAt(a.id, at(2, 11), l.id)).toBeNull();
  });
});

describe("schedules", () => {
  it("an item with a schedule sells only inside it; one with none is always on", () => {
    const a = item(), b = item("Item B");
    av.setRules(a.id, null, [{ days: [1, 2, 3, 4, 5], start: "06:00", end: "11:00" }]);
    expect(codeAt(a.id, at(1, 6, 0))).toBeNull();
    expect(codeAt(a.id, at(1, 10, 59))).toBeNull();
    expect(codeAt(a.id, at(1, 11, 0))).toBe("ITEM_NOT_AVAILABLE");
    expect(codeAt(a.id, at(1, 5, 59))).toBe("ITEM_NOT_AVAILABLE");
    expect(codeAt(a.id, at(0, 8))).toBe("ITEM_NOT_AVAILABLE"); // Sunday
    expect(codeAt(b.id, at(0, 3))).toBeNull();
    expect(() => quote(loadQuoteContext(db, a.id, at(1, 12))!, { variantId: null, qty: 1, selections: [], discount: null })).toThrow(/only sold Mon, Tue, Wed, Thu, Fri 06:00-11:00/);
  });
  it("several windows, and one that crosses midnight covers the early hours of the next day", () => {
    const a = item();
    av.setRules(a.id, null, [{ days: [5, 6], start: "22:00", end: "02:00" }, { days: [0], start: "12:00", end: "24:00" }]);
    expect(codeAt(a.id, at(5, 23))).toBeNull(); // Friday night
    expect(codeAt(a.id, at(6, 1))).toBeNull(); // Saturday 01:00 (Friday's window)
    expect(codeAt(a.id, at(6, 2))).toBe("ITEM_NOT_AVAILABLE");
    expect(codeAt(a.id, at(0, 1))).toBeNull(); // Sunday 01:00 (Saturday's window)
    expect(codeAt(a.id, at(0, 13))).toBeNull();
    expect(codeAt(a.id, at(0, 23, 59))).toBeNull();
    expect(codeAt(a.id, at(1, 0, 0))).toBe("ITEM_NOT_AVAILABLE");
  });
  it("a variant can have its own schedule; an empty list removes it", () => {
    const a = item();
    const vs = new VariantService(db);
    const s = vs.save({ productId: a.id, axes: [{ axis: "Size", value: "S" }], priceMinor: 400 });
    av.setRules(a.id, s.id, [{ days: [1], start: "09:00", end: "10:00" }]);
    expect(codeAt(a.id, at(1, 11), s.id)).toBe("VARIANT_NOT_AVAILABLE");
    expect(codeAt(a.id, at(1, 9, 30), s.id)).toBeNull();
    av.setRules(a.id, s.id, []);
    expect(codeAt(a.id, at(1, 11), s.id)).toBeNull();
    expect(av.get(a.id).variants[s.id]).toBeUndefined();
  });
  it("rejects bad windows and unknown things", () => {
    const a = item();
    expect(() => av.setRules(a.id, null, [{ days: [], start: "09:00", end: "10:00" }])).toThrow(/at least one day/);
    expect(() => av.setRules(a.id, null, [{ days: [7], start: "09:00", end: "10:00" }])).toThrow(/at least one day/);
    expect(() => av.setRules(a.id, null, [{ days: [1], start: "9am", end: "10:00" }])).toThrow(/time like/);
    expect(() => av.setRules(a.id, null, [{ days: [1], start: "24:00", end: "10:00" }])).toThrow(/time like/);
    expect(() => av.setRules(a.id, null, [{ days: [1], start: "09:00", end: "09:00" }])).toThrow(/same time/);
    expect(() => av.setRules("nope", null, [])).toThrow(/not found/);
    expect(() => av.setRules(a.id, "nope", [])).toThrow(/does not belong/);
  });
  it("reads back as days and HH:MM", () => {
    const a = item();
    const saved = av.setRules(a.id, null, [{ days: [3, 1], start: "07:05", end: "10:00" }]);
    expect(saved).toMatchObject([{ days: [1, 3], start: "07:05", end: "10:00" }]);
    expect(av.get(a.id).item).toEqual(saved);
  });
});

describe("where availability applies", () => {
  it("a bundle choice whose component is sold out today is unusable, and the POS catalogue says so", () => {
    const a = item("Item A"), b = item("Item B"), c = item("Item C"), deal = item("Deal A");
    new BundleService(db).save(deal.id, { slots: [{ name: "Side", choices: [{ productId: b.id, isDefault: true }, { productId: c.id }] }] });
    av.setSoldOut([{ productId: b.id }], true, "today", at(1, 10));
    const slot = loadQuoteContext(db, deal.id, at(1, 11))!.bundle!.slots[0]!;
    expect(slot.choices.map((x) => x.usable)).toEqual([false, true]);
    expect(codeAt(deal.id, at(1, 11))).toBe("BUNDLE_CHOICE_UNAVAILABLE"); // the default is gone
    const pos = loadPosCatalog(db, at(1, 11));
    expect(pos.items.find((i) => i.id === deal.id)!.bundle!.slots[0]!.choices.map((x) => x.available)).toEqual([false, true]);
    expect(pos.items.find((i) => i.id === a.id)!.available).toBe(true);
  });
  it("posCatalog shows effective availability with the reason, for items and variants", () => {
    const a = item("Item A"), b = item("Item B");
    const s = new VariantService(db).save({ productId: b.id, axes: [{ axis: "Size", value: "S" }], priceMinor: 400 });
    av.setRules(a.id, null, [{ days: [1], start: "06:00", end: "11:00" }]);
    av.setSoldOut([{ productId: b.id, variantId: s.id }], true, "today", at(1, 10));
    const open = loadPosCatalog(db, at(1, 8)).items;
    expect(open.find((i) => i.id === a.id)).toMatchObject({ available: true, unavailableReason: null });
    expect(open.find((i) => i.id === b.id)!.variants[0]).toMatchObject({ available: false, unavailableReason: "is sold out for today" });
    const late = loadPosCatalog(db, at(1, 12)).items;
    expect(late.find((i) => i.id === a.id)).toMatchObject({ available: false, unavailableReason: "is only sold Mon 06:00-11:00" });
  });
  it("checkout follows the shop clock; paying an order already taken ignores availability", () => {
    const a = item();
    let now = at(1, 10);
    const sales = new SaleService(db, "T", () => now);
    const orders = new OrderService(db, "T", () => now);
    av.setRules(a.id, null, [{ days: [1], start: "06:00", end: "11:00" }]);
    const o = orders.create({ type: "takeaway", userId });
    orders.addItem(o.id, { productId: a.id, qty: 1 });
    now = at(1, 11, 5); // the window has closed
    expect(() => sales.checkout({ userId, shiftId, lines: [{ productId: a.id, qty: 1 }], payments: [{ method: "cash", amountMinor: 500 }] })).toThrow(/^ITEM_NOT_AVAILABLE: Item A is only sold/);
    av.setSoldOut([{ productId: a.id }], true, "until_restocked");
    const sale = orders.pay(o.id, { payments: [{ method: "cash", amountMinor: 500 }], shiftId, userId });
    expect(sale.totalMinor).toBe(500);
    expect(db.prepare("SELECT COUNT(*) n FROM sales").get()).toEqual({ n: 1 });
  });
});
