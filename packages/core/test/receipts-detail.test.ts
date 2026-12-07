import { beforeEach, describe, expect, it } from "vitest";
import {
  BundleService, OptionService, OrderService, ProductService, PurchaseService, RefundService, SaleService, ShiftService, UserService, VariantService,
  baseItemName, formatKitchenTicket, formatReceipt, formatRefundReceipt, openDatabase, type Db,
} from "../src/index.js";

let db: Db;
let products: ProductService;
let sales: SaleService;
let userId: string;
let shiftId: string;

beforeEach(() => {
  db = openDatabase(":memory:");
  products = new ProductService(db);
  sales = new SaleService(db, "T1");
  userId = new UserService(db).create({ name: "Owner A", pin: "2468", role: "owner" }).id;
  shiftId = new ShiftService(db).open(userId, 0).id;
});

const opts = { storeName: "Shop A", width: 32 };
const stocked = (name: string, price: number) => {
  const p = products.create({ name, priceMinor: price, taxRateBp: 0, trackStock: true });
  new PurchaseService(db).record({ items: [{ productId: p.id, qty: 100, costMinor: 10_000 }], paidMinor: 10_000 });
  return p;
};

/** Item A in sizes S and L, an extras group (an add-on and a removal), and a deal made of Item B, Item C and two Item D. */
function menu() {
  const onion = stocked("Ingredient A", 0);
  const a = products.create({ name: "Item A", priceMinor: 800, taxRateBp: 0, trackStock: false });
  const vs = new VariantService(db);
  vs.save({ productId: a.id, axes: [{ axis: "Size", value: "S" }], priceMinor: 700 });
  const l = vs.save({ productId: a.id, axes: [{ axis: "Size", value: "L" }], priceMinor: 900 });
  const g = new OptionService(db).save({
    name: "Extras", mode: "multiple",
    values: [{ name: "Extra A", priceDeltaMinor: 100 }, { name: "No Ingredient A", priceDeltaMinor: 0, ingredient: { productId: onion.id, qty: 1, mode: "remove" } }],
  });
  new OptionService(db).setItemGroups(a.id, [g.id]);
  const b = stocked("Item B", 300), c = stocked("Item C", 350), d = stocked("Item D", 200);
  const deal = products.create({ name: "Deal A", priceMinor: 1_000, taxRateBp: 0, trackStock: false });
  const saved = new BundleService(db).save(deal.id, { slots: [
    { name: "Main", choices: [{ productId: b.id, isDefault: true }] },
    { name: "Side", choices: [{ productId: c.id, isDefault: true }] },
    { name: "Drink", qty: 2, choices: [{ productId: d.id, isDefault: true }] },
  ] });
  return { a, l, g, deal, saved, onion };
}

describe("receipt", () => {
  it("prints the version, options and deal contents on their own lines under the item name", () => {
    const { a, l, g, deal } = menu();
    const sale = sales.checkout({
      userId, shiftId,
      lines: [
        { productId: a.id, variantId: l.id, qty: 2, options: [{ groupId: g.id, valueId: g.values[0]!.id }, { groupId: g.id, valueId: g.values[1]!.id }] },
        { productId: deal.id, qty: 1 },
      ],
      payments: [{ method: "cash", amountMinor: 10_000 }],
    });
    const lines = formatReceipt(sale, opts).split("\n");
    const i = lines.indexOf("Item A");
    expect(lines.slice(i, i + 5)).toEqual(["Item A", "  L", "  + Extra A", "  - No Ingredient A", expect.stringMatching(/^ {2}2 x .*2,000\.00$|^ {2}2 x/)]);
    const j = lines.indexOf("Deal A");
    expect(lines.slice(j, j + 5)).toEqual(["Deal A", "  Main: Item B", "  Side: Item C", "  Drink: Item D x2", expect.stringMatching(/^ {2}1 x /)]);
    expect(lines.every((x) => x.length <= 32)).toBe(true);
    expect(lines.join("\n")).not.toMatch(/Item A \(L\)/);
  });
  it("wraps long lines instead of cutting them off", () => {
    const p = products.create({ name: "A very long item name that is longer than the paper", priceMinor: 100, taxRateBp: 0, trackStock: false });
    const sale = sales.checkout({ userId, shiftId, lines: [{ productId: p.id, qty: 1 }], payments: [{ method: "cash", amountMinor: 100 }] });
    const lines = formatReceipt(sale, opts).split("\n");
    expect(lines.every((x) => x.length <= 32)).toBe(true);
    expect(lines.join(" ")).toContain("longer than the paper");
  });
  it("a plain line prints exactly as before", () => {
    const p = products.create({ name: "Item E", priceMinor: 250, taxRateBp: 0, trackStock: false });
    const sale = sales.checkout({ userId, shiftId, lines: [{ productId: p.id, qty: 2 }], payments: [{ method: "cash", amountMinor: 500 }] });
    const lines = formatReceipt(sale, opts).split("\n");
    const i = lines.indexOf("Item E");
    expect(lines.slice(i, i + 2)).toEqual(["Item E", expect.stringMatching(/^ {2}2 x /)]);
    expect(lines[i + 2]).toMatch(/^-+$/);
  });
  it("baseItemName leaves a name alone when it does not end with the built suffix", () => {
    expect(baseItemName({ name: "Item A (L) + Extra A", variantName: "L", options: [{ name: "Extra A", qty: 1 }] })).toBe("Item A");
    expect(baseItemName({ name: "Item A renamed", variantName: "L", options: [{ name: "Extra A", qty: 1 }] })).toBe("Item A renamed");
    expect(baseItemName({ name: "Item A + Extra A x 2", options: [{ name: "Extra A", qty: 2 }] })).toBe("Item A");
  });
});

describe("refund slip", () => {
  it("shows what came back, with the deal contents, and the money returned", () => {
    const { deal } = menu();
    const sale = sales.checkout({ userId, shiftId, lines: [{ productId: deal.id, qty: 3 }], payments: [{ method: "cash", amountMinor: 3_000 }] });
    const refund = new RefundService(db).refund({ saleId: sale.id, lines: [{ saleItemId: sale.items[0]!.id, qty: 1 }], reason: "Wrong order", restock: true, method: "cash" }, { userId, userName: "Owner A", shiftId });
    const text = formatRefundReceipt(refund, sales.get(sale.id)!, opts);
    const lines = text.split("\n");
    expect(lines).toContain("REFUND");
    const j = lines.indexOf("Deal A");
    expect(lines.slice(j, j + 5)).toEqual(["Deal A", "  Main: Item B", "  Side: Item C", "  Drink: Item D x2", expect.stringMatching(/^ {2}1 of 3 returned +-\$10\.00$/)]);
    expect(text).toMatch(/REFUNDED +\$10\.00/);
    expect(text).toMatch(/Paid back by +Cash/);
    expect(text).toContain("Reason: Wrong order");
    expect(lines.every((x) => x.length <= 32)).toBe(true);
  });
});

describe("kitchen ticket", () => {
  it("lists the version, options (a removal with a minus) and deal contents under each item", () => {
    const { a, l, g, deal } = menu();
    const orders = new OrderService(db, "T1");
    const o = orders.create({ type: "takeaway", userId });
    orders.addItem(o.id, { productId: a.id, variantId: l.id, qty: 2, options: [{ groupId: g.id, valueId: g.values[0]!.id }, { groupId: g.id, valueId: g.values[1]!.id }], note: "well done" });
    orders.addItem(o.id, { productId: deal.id, qty: 1 });
    const ticket = orders.sendToKitchen(o.id);
    expect(ticket.items[0]).toMatchObject({ variant: "L", options: [{ name: "Extra A", mode: "add" }, { name: "No Ingredient A", mode: "remove" }] });
    const lines = formatKitchenTicket(ticket, { width: 28 }).split("\n");
    const i = lines.indexOf("2 x Item A");
    expect(lines.slice(i, i + 5)).toEqual(["2 x Item A", "    L", "    + Extra A", "    - No Ingredient A", "    NOTE: well done"]);
    const j = lines.indexOf("1 x Deal A");
    expect(lines.slice(j, j + 4)).toEqual(["1 x Deal A", "    Main: Item B", "    Side: Item C", "    Drink: Item D x2"]);
    expect(lines.every((x) => x.length <= 28)).toBe(true);
  });
  it("an old ticket without the new fields still prints", () => {
    const text = formatKitchenTicket({ orderId: "x", token: 7, type: "takeaway", tableLabel: null, note: null, items: [{ name: "Item A", qty: 1, modifiers: ["Extra A"], note: null }] });
    expect(text.split("\n").slice(3, 5)).toEqual(["1 x Item A", "    + Extra A"]);
  });
});
