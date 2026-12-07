import { beforeEach, describe, expect, it } from "vitest";
import { BundleService, ProductService, PurchaseService, RefundService, SaleService, ShiftService, UserService, loadQuoteContext, openDatabase, quote, type Db } from "../src/index.js";

let db: Db;
let products: ProductService;
let bundles: BundleService;
let sales: SaleService;
let shiftId: string;
let userId: string;

beforeEach(() => {
  db = openDatabase(":memory:");
  products = new ProductService(db);
  bundles = new BundleService(db);
  sales = new SaleService(db, "T1");
  userId = new UserService(db).create({ name: "Owner A", pin: "2468", role: "owner" }).id;
  shiftId = new ShiftService(db).open(userId, 0).id;
});

const onHand = (id: string) => (db.prepare("SELECT COALESCE(SUM(qty_delta),0) q FROM stock_movements WHERE product_id = ?").get(id) as { q: number }).q;
const cash = (n = 1_000_000) => [{ method: "cash" as const, amountMinor: n }];

/** Item A (main), Item B / Item C (sides), Item D (drink). All stocked, cost 100/unit, taxed at `bp`. */
function menu(bp = 1_000) {
  const mk = (name: string, price: number) => {
    const p = products.create({ name, priceMinor: price, taxRateBp: bp, trackStock: true });
    new PurchaseService(db).record({ items: [{ productId: p.id, qty: 50, costMinor: 50 * 100 }], paidMinor: 5_000 });
    return p;
  };
  const a = mk("Item A", 800), b = mk("Item B", 300), c = mk("Item C", 350), d = mk("Item D", 200);
  const deal = products.create({ name: "Deal A", priceMinor: 1_000, taxRateBp: bp, trackStock: false });
  bundles.save(deal.id, {
    slots: [
      { name: "Main", choices: [{ productId: a.id, isDefault: true }] },
      { name: "Side", choices: [{ productId: b.id, isDefault: true }, { productId: c.id, upchargeMinor: 50 }] },
      { name: "Drink", qty: 2, choices: [{ productId: d.id, isDefault: true }] },
    ],
  });
  return { a, b, c, d, deal };
}
const slotId = (dealId: string, name: string) => bundles.get(dealId)!.slots.find((s) => s.name === name)!;

describe("defining a bundle", () => {
  it("saves slots and choices and reads them back", () => {
    const { deal, b } = menu();
    const side = slotId(deal.id, "Side");
    expect(side.choices.map((c) => [c.name, c.upchargeMinor, c.isDefault])).toEqual([["Item B", 0, true], ["Item C", 50, false]]);
    expect(side.choices[0]!.productId).toBe(b.id);
    expect(slotId(deal.id, "Drink").qty).toBe(2);
  });
  it("rejects a component with another tax rate, with a clear message", () => {
    const { deal } = menu(1_000);
    const odd = products.create({ name: "Item E", priceMinor: 100, taxRateBp: 500 });
    expect(() => bundles.save(deal.id, { slots: [{ name: "Side", choices: [{ productId: odd.id }] }] })).toThrow(/BUNDLE_MIXED_TAX: Item E is taxed at 5% but Deal A is taxed at 10%/);
  });
  it("rejects nesting, self-reference, empty slots, two defaults and variants", () => {
    const { deal, a } = menu();
    const other = products.create({ name: "Deal B", priceMinor: 500, taxRateBp: 1_000 });
    expect(() => bundles.save(other.id, { slots: [{ name: "X", choices: [{ productId: deal.id }] }] })).toThrow(/cannot contain another bundle/);
    expect(() => bundles.save(deal.id, { slots: [{ name: "X", choices: [{ productId: deal.id }] }] })).toThrow(/cannot contain itself/);
    expect(() => bundles.save(deal.id, { slots: [{ name: "X", choices: [] }] })).toThrow(/at least one choice/);
    expect(() => bundles.save(deal.id, { slots: [] })).toThrow(/at least one slot/);
    expect(() => bundles.save(deal.id, { slots: [{ name: "X", choices: [{ productId: a.id, isDefault: true }, { productId: other.id, isDefault: true }] }] })).toThrow();
    expect(() => bundles.save(a.id, { slots: [{ name: "X", choices: [{ productId: products.create({ name: "Item F", priceMinor: 1, taxRateBp: 1_000 }).id }] }] })).toThrow(/choice inside another bundle/);
  });
  it("clear makes it an ordinary item again", () => {
    const { deal } = menu();
    bundles.clear(deal.id);
    expect(bundles.get(deal.id)).toBeUndefined();
    expect(bundles.isBundle(deal.id)).toBe(false);
  });
});

describe("quote", () => {
  const q = (id: string, req: Partial<Parameters<typeof quote>[1]> = {}) => quote(loadQuoteContext(db, id)!, { variantId: null, qty: 1, selections: [], discount: null, ...req });

  it("prices the bundle once; defaults fill unchosen slots; parts are never charged on top", () => {
    const { deal } = menu();
    const r = q(deal.id);
    expect(r.unitPriceMinor).toBe(1_000);
    expect(r.taxMinor).toBe(100);
    expect(r.totalMinor).toBe(1_100);
    expect(r.components.map((c) => [c.slotName, c.name, c.qtyPerUnit])).toEqual([["Main", "Item A", 1], ["Side", "Item B", 1], ["Drink", "Item D", 2]]);
  });
  it("a paid upgrade adds its upcharge once per bundle", () => {
    const { deal, c } = menu();
    const side = slotId(deal.id, "Side");
    const r = q(deal.id, { qty: 3, components: [{ slotId: side.id, choiceId: side.choices.find((x) => x.productId === c.id)!.id }] });
    expect(r.unitPriceMinor).toBe(1_050);
    expect(r.grossMinor).toBe(3_150);
    expect(r.components.find((x) => x.slotName === "Side")!.name).toBe("Item C");
  });
  it("refuses unknown, duplicate and foreign picks with stable codes", () => {
    const { deal } = menu();
    const side = slotId(deal.id, "Side");
    expect(() => q(deal.id, { components: [{ slotId: "nope", choiceId: "x" }] })).toThrow(/^BUNDLE_SLOT_NOT_FOUND/);
    expect(() => q(deal.id, { components: [{ slotId: side.id, choiceId: "x" }] })).toThrow(/^BUNDLE_CHOICE_NOT_FOUND/);
    expect(() => q(deal.id, { components: [{ slotId: side.id, choiceId: side.choices[0]!.id }, { slotId: side.id, choiceId: side.choices[1]!.id }] })).toThrow(/^BUNDLE_SLOT_DUPLICATE/);
  });
  it("an archived component makes its choice unavailable", () => {
    const { deal, c } = menu();
    products.update(c.id, { active: false });
    const side = slotId(deal.id, "Side");
    expect(() => q(deal.id, { components: [{ slotId: side.id, choiceId: side.choices[1]!.id }] })).toThrow(/^BUNDLE_CHOICE_UNAVAILABLE/);
  });
  it("property: for many prices, quantities and discounts the total is bundle price x qty, discount and tax, whatever the parts cost", () => {
    let seed = 12345;
    const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n);
    for (const bp of [0, 500, 1_000, 1_850]) {
      const db2 = openDatabase(":memory:");
      const ps = new ProductService(db2);
      const parts = [0, 1, 2].map((k) => ps.create({ name: `Part ${k}`, priceMinor: 100, taxRateBp: bp, trackStock: false }));
      const deal = ps.create({ name: "Deal", priceMinor: 100, taxRateBp: bp, trackStock: false });
      for (let i = 0; i < 60; i++) {
        for (const p of [...parts, deal]) ps.update(p.id, { priceMinor: 1 + rnd(5_000) });
        const up = rnd(300);
        new BundleService(db2).save(deal.id, { slots: [{ name: "S1", choices: [{ productId: parts[0]!.id, isDefault: true }, { productId: parts[1]!.id, upchargeMinor: up }] }, { name: "S2", qty: 1 + rnd(3), choices: [{ productId: parts[2]!.id, isDefault: true }] }] });
        const qty = 1 + rnd(7);
        const ctx = loadQuoteContext(db2, deal.id)!;
        const pickUp = rnd(2) === 1;
        const slot = ctx.bundle!.slots[0]!;
        const disc = rnd(3) === 0 ? { kind: "percent" as const, basisPoints: rnd(5_000) } : null;
        const r = quote(ctx, { variantId: null, qty, selections: [], components: pickUp ? [{ slotId: slot.id, choiceId: slot.choices[1]!.id }] : [], discount: disc });
        const unit = ctx.item.basePriceMinor + (pickUp ? up : 0);
        expect(r.unitPriceMinor).toBe(unit);
        expect(r.grossMinor).toBe(unit * qty);
        expect(r.netMinor).toBe(r.grossMinor - r.discountMinor);
        expect(r.totalMinor).toBe(r.netMinor + r.taxMinor);
        expect(r.taxMinor).toBe(Math.round((r.netMinor * bp) / 10_000));
      }
    }
  });
});

describe("checkout", () => {
  it("snapshots the parts, shares net and tax exactly, and takes stock and cost from the parts", () => {
    const { deal, a, b, c, d } = menu();
    const side = slotId(deal.id, "Side");
    const sale = sales.checkout({ userId, shiftId, lines: [{ productId: deal.id, qty: 2, components: [{ slotId: side.id, choiceId: side.choices.find((x) => x.productId === c.id)!.id }] }], payments: cash() });
    const line = sale.items[0]!;
    expect(line.components.map((x) => [x.name, x.qty])).toEqual([["Item A", 2], ["Item C", 2], ["Item D", 4]]);
    expect(line.components.reduce((s, x) => s + x.netMinor, 0)).toBe(line.totalMinor - line.taxMinor);
    expect(line.components.reduce((s, x) => s + x.taxMinor, 0)).toBe(line.taxMinor);
    expect(onHand(a.id)).toBe(48); expect(onHand(b.id)).toBe(50); expect(onHand(c.id)).toBe(48); expect(onHand(d.id)).toBe(46);
    expect(line.components.reduce((s, x) => s + x.cogsMinor, 0)).toBe(800);
    const again = sales.get(sale.id)!;
    expect(again.items[0]!.components).toEqual(line.components);
    expect(db.prepare("SELECT cogs_minor FROM sale_items WHERE id = ?").get(line.id)).toEqual({ cogs_minor: 800 });
  });
  it("refuses the sale, and changes nothing, when a part is out of stock", () => {
    const { deal, d } = menu();
    expect(() => sales.checkout({ userId, shiftId, lines: [{ productId: deal.id, qty: 26 }], payments: cash() })).toThrow(/Not enough stock for Item D/);
    expect(onHand(d.id)).toBe(50);
    expect(db.prepare("SELECT COUNT(*) n FROM sales").get()).toEqual({ n: 0 });
  });
  it("a deal sells without any parts being charged on top (total is the deal price)", () => {
    const { deal } = menu();
    const sale = sales.checkout({ userId, shiftId, lines: [{ productId: deal.id, qty: 1 }], payments: cash() });
    expect(sale.totalMinor).toBe(1_100);
  });
});

describe("refund of a bundle line", () => {
  it("a partial refund returns the parts pro rata and the whole refund returns them all", () => {
    const { deal, a, b, d } = menu();
    const sale = sales.checkout({ userId, shiftId, lines: [{ productId: deal.id, qty: 4 }], payments: cash() });
    expect(onHand(a.id)).toBe(46);
    const refunds = new RefundService(db);
    const ctx = { userId, userName: "Owner A", shiftId };
    const first = refunds.refund({ saleId: sale.id, lines: [{ saleItemId: sale.items[0]!.id, qty: 1 }], reason: "r", restock: true, method: "cash" }, ctx);
    expect(first.amountMinor).toBe(1_100);
    expect(onHand(a.id)).toBe(47); expect(onHand(b.id)).toBe(47); expect(onHand(d.id)).toBe(44);
    refunds.refund({ saleId: sale.id, lines: [{ saleItemId: sale.items[0]!.id, qty: 3 }], reason: "r", restock: true, method: "cash" }, ctx);
    expect(onHand(a.id)).toBe(50); expect(onHand(b.id)).toBe(50); expect(onHand(d.id)).toBe(50);
  });
});
