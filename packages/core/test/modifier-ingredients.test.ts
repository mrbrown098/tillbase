import { beforeEach, describe, expect, it } from "vitest";
import { InventoryService, OptionService, OrderService, ProductService, PurchaseService, RecipeService, RefundService, SaleService, ShiftService, UserService, openDatabase, type Db } from "../src/index.js";

let db: Db;
let products: ProductService;
let orders: OrderService;
let shiftId: string;
let userId: string;

beforeEach(() => {
  db = openDatabase(":memory:");
  products = new ProductService(db);
  orders = new OrderService(db, "T1");
  userId = new UserService(db).create({ name: "Owner A", pin: "2468", role: "owner" }).id;
  shiftId = new ShiftService(db).open(userId, 0).id;
});

const onHand = (id: string) => (db.prepare("SELECT COALESCE(SUM(qty_delta),0) q FROM stock_movements WHERE product_id = ?").get(id) as { q: number }).q;
const pay = (id: string) => orders.pay(id, { payments: [{ method: "cash", amountMinor: 1_000_000 }], shiftId, userId });

function setup() {
  const topping = products.create({ name: "Ingredient A", kind: "ingredient", unit: "kg", priceMinor: 0 });
  new PurchaseService(db).record({ items: [{ productId: topping.id, qty: 10, costMinor: 1_000 }], paidMinor: 1_000 });
  const dish = products.create({ name: "Item A", priceMinor: 1_000, taxRateBp: 0, trackStock: false });
  return { topping, dish };
}

describe("add-on (flat modifier) ingredients are used up when an order is paid", () => {
  it("uses qty x ingredient per unit, adds its cost to the sale line and keeps the sale consistent", () => {
    const { topping, dish } = setup();
    expect(onHand(topping.id)).toBe(10);
    const mod = orders.addModifier({ name: "Extra A", priceMinor: 100, ingredientId: topping.id, ingredientQty: 0.25 });
    const o = orders.create({ type: "takeaway", userId });
    orders.addItem(o.id, { productId: dish.id, qty: 2, modifierIds: [mod.id] });
    const sale = pay(o.id);
    expect(onHand(topping.id)).toBeCloseTo(9.5, 10); // 0.25 x 2 dishes
    expect(sale.totalMinor).toBe(2_200);
    const line = db.prepare("SELECT name, cogs_minor FROM sale_items WHERE sale_id = ?").get(sale.id) as { name: string; cogs_minor: number };
    expect(line.name).toContain("Extra A");
    expect(line.cogs_minor).toBe(50);
    const mv = db.prepare("SELECT qty_delta, ref_type, ref_id FROM stock_movements WHERE product_id = ? AND qty_delta < 0").all(topping.id);
    expect(mv).toEqual([{ qty_delta: -0.5, ref_type: "sale", ref_id: sale.id }]);
  });

  it("refuses the whole payment, and changes nothing, when there is not enough of the ingredient", () => {
    const { topping, dish } = setup();
    const mod = orders.addModifier({ name: "Extra A", priceMinor: 100, ingredientId: topping.id, ingredientQty: 6 });
    const o = orders.create({ type: "takeaway", userId });
    orders.addItem(o.id, { productId: dish.id, qty: 2, modifierIds: [mod.id] });
    expect(() => pay(o.id)).toThrow(/Not enough stock for Ingredient A/);
    expect(onHand(topping.id)).toBe(10);
    expect(db.prepare("SELECT COUNT(*) n FROM sales").get()).toEqual({ n: 0 });
    expect(orders.open().map((x) => x.id)).toContain(o.id);
  });
});

describe("catalogue option values that use ingredients", () => {
  /** Dish "Item A" with a recipe of 1 unit of Ingredient A (cost 100 each) and 2 of Ingredient B (cost 10 each). */
  function menu() {
    const a = products.create({ name: "Ingredient A", kind: "ingredient", unit: "kg", priceMinor: 0 });
    const b = products.create({ name: "Ingredient B", kind: "ingredient", unit: "kg", priceMinor: 0 });
    const c = products.create({ name: "Ingredient C", kind: "ingredient", unit: "kg", priceMinor: 0 });
    const buy = new PurchaseService(db);
    buy.record({ items: [{ productId: a.id, qty: 10, costMinor: 1_000 }], paidMinor: 1_000 });
    buy.record({ items: [{ productId: b.id, qty: 100, costMinor: 1_000 }], paidMinor: 1_000 });
    buy.record({ items: [{ productId: c.id, qty: 10, costMinor: 2_000 }], paidMinor: 2_000 });
    const dish = products.create({ name: "Item A", priceMinor: 1_000, taxRateBp: 0, trackStock: false });
    new RecipeService(db).set(dish.id, [{ ingredientId: a.id, qty: 1 }, { ingredientId: b.id, qty: 2 }]);
    const groups = new OptionService(db);
    const extras = groups.save({
      name: "Extras", mode: "multiple",
      values: [
        { name: "Extra A", priceDeltaMinor: 100, ingredient: { productId: a.id, qty: 0.5 } },
        { name: "No B", priceDeltaMinor: 0, ingredient: { mode: "remove", productId: b.id, qty: 2 } },
        { name: "C not A", priceDeltaMinor: 50, ingredient: { mode: "replace", productId: c.id, qty: 0.25, replacesProductId: a.id, replacesQty: 1 } },
        { name: "Plain", priceDeltaMinor: 0 },
      ],
    });
    groups.setItemGroups(dish.id, [extras.id]);
    const val = (n: string) => extras.values.find((v) => v.name === n)!.id;
    return { a, b, c, dish, extras, val };
  }
  const sell = (m: ReturnType<typeof menu>, qty: number, picks: [string, number?][], payMinor = 1_000_000) =>
    new SaleService(db, "T").checkout({
      userId, shiftId, lines: [{ productId: m.dish.id, qty, options: picks.map(([n, q]) => ({ groupId: m.extras.id, valueId: m.val(n), ...(q ? { qty: q } : {}) })) }],
      payments: [{ method: "cash", amountMinor: payMinor }],
    });
  const q = (id: string) => onHand(id);

  it("add: uses the extra amount per unit and per time chosen, on top of the recipe", () => {
    const m = menu();
    const sale = sell(m, 2, [["Extra A", 2]]);
    expect(q(m.a.id)).toBeCloseTo(10 - 2 * 1 - 2 * 2 * 0.5, 9); // recipe 2, extras 2
    expect(q(m.b.id)).toBeCloseTo(100 - 4, 9);
    expect(sale.items[0]!.cogsMinor).toBe(Math.round(4 * 100) + Math.round(4 * 10));
  });

  it("remove: uses less of the recipe, never below zero", () => {
    const m = menu();
    sell(m, 1, [["No B"]]);
    expect(q(m.b.id)).toBe(100);
    sell(m, 1, [["No B", 3]]);
    expect(q(m.b.id)).toBe(100);
    expect(q(m.a.id)).toBeCloseTo(8, 9);
  });

  it("replace: takes the replaced ingredient out and puts the new one in", () => {
    const m = menu();
    const sale = sell(m, 3, [["C not A"]]);
    expect(q(m.a.id)).toBeCloseTo(10 - 3 * (1 - 1), 9);
    expect(q(m.c.id)).toBeCloseTo(10 - 0.75, 9);
    expect(sale.items[0]!.cogsMinor).toBe(Math.round(3 * 0.25 * 200) + Math.round(6 * 10));
  });

  it("an option without a link consumes nothing extra", () => {
    const m = menu();
    sell(m, 1, [["Plain"]]);
    expect(q(m.a.id)).toBe(9);
    expect(q(m.b.id)).toBe(98);
    expect(q(m.c.id)).toBe(10);
  });

  it("snapshots what each choice used on the sale line", () => {
    const m = menu();
    const sale = sell(m, 1, [["Extra A"], ["C not A"], ["Plain"]]);
    const opts = new SaleService(db, "T").get(sale.id)!.items[0]!.options;
    expect(opts.find((o) => o.name === "Extra A")!.stock).toEqual({ mode: "add", productId: m.a.id, name: "Ingredient A", qty: 0.5, replacesProductId: null, replacesName: null, replacesQty: 0 });
    expect(opts.find((o) => o.name === "C not A")!.stock).toMatchObject({ mode: "replace", productId: m.c.id, replacesProductId: m.a.id, replacesName: "Ingredient A", replacesQty: 1 });
    expect(opts.find((o) => o.name === "Plain")!.stock).toBeUndefined();
    // The snapshot is a record: changing the link afterwards does not change the old sale.
    new OptionService(db).save({ id: m.extras.id, name: "Extras", mode: "multiple", values: [{ id: m.val("Extra A"), name: "Extra A", ingredient: null }] });
    expect(new SaleService(db, "T").get(sale.id)!.items[0]!.options.find((o) => o.name === "Extra A")!.stock!.qty).toBe(0.5);
  });

  it("refuses the whole sale, changing nothing, when an option's ingredient is short (even with the same ingredient in the recipe)", () => {
    const m = menu();
    expect(() => sell(m, 5, [["Extra A", 4]])).toThrow(/Not enough stock for Ingredient A \(have 10 kg, need 15 kg\)/);
    expect(q(m.a.id)).toBe(10);
    expect(db.prepare("SELECT COUNT(*) n FROM sales").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT COUNT(*) n FROM stock_movements WHERE reason = 'sale'").get()).toEqual({ n: 0 });
  });

  it("a refund gives back exactly what the sale used, pro rata, option movements included", () => {
    const m = menu();
    const sale = sell(m, 4, [["Extra A"], ["C not A"]]);
    const usedA = 10 - q(m.a.id);
    const usedC = 10 - q(m.c.id);
    expect(usedA).toBeCloseTo(4 * (1 + 0.5 - 1), 9);
    expect(usedC).toBeCloseTo(1, 9);
    const refunds = new RefundService(db);
    const ctx = { userId, userName: "Owner A", shiftId };
    refunds.refund({ saleId: sale.id, lines: [{ saleItemId: sale.items[0]!.id, qty: 1 }], reason: "r", restock: true, method: "cash" }, ctx);
    expect(q(m.c.id)).toBeCloseTo(10 - 0.75, 9);
    expect(q(m.a.id)).toBeCloseTo(10 - usedA * 0.75, 9);
    refunds.refund({ saleId: sale.id, lines: [{ saleItemId: sale.items[0]!.id, qty: 3 }], reason: "r", restock: true, method: "cash" }, ctx);
    expect(q(m.a.id)).toBeCloseTo(10, 9);
    expect(q(m.b.id)).toBeCloseTo(100, 9);
    expect(q(m.c.id)).toBeCloseTo(10, 9);
  });

  it("a refund without restock leaves the stock used, and a void gives everything back", () => {
    const m = menu();
    const s1 = sell(m, 1, [["Extra A"]]);
    new RefundService(db).refund({ saleId: s1.id, lines: [{ saleItemId: s1.items[0]!.id, qty: 1 }], reason: "r", restock: false, method: "cash" }, { userId, userName: "Owner A", shiftId });
    expect(q(m.a.id)).toBeCloseTo(8.5, 9);
    const s2 = sell(m, 2, [["Extra A"], ["No B"]]);
    new SaleService(db, "T").voidSale(s2.id, "mistake");
    expect(q(m.a.id)).toBeCloseTo(8.5, 9);
    expect(q(m.b.id)).toBeCloseTo(98, 9);
  });

  it("an order paid at the till uses the options' ingredients too", () => {
    const m = menu();
    const o = orders.create({ type: "takeaway", userId });
    orders.addItem(o.id, { productId: m.dish.id, qty: 1, options: [{ groupId: m.extras.id, valueId: m.val("Extra A") }] });
    pay(o.id);
    expect(q(m.a.id)).toBeCloseTo(8.5, 9);
  });

  it("checks the link when it is saved", () => {
    const m = menu();
    const save = (ingredient: never) => () => new OptionService(db).save({ name: "G2", mode: "multiple", values: [{ name: "V", ingredient }] });
    expect(save({ productId: "nope", qty: 1 } as never)).toThrow(/not found/);
    expect(save({ productId: m.a.id, qty: 0 } as never)).toThrow(/more than zero/);
    expect(save({ productId: m.a.id, qty: 1, mode: "replace" } as never)).toThrow(/Choose the ingredient this choice replaces/);
    expect(save({ productId: m.a.id, qty: 1, mode: "replace", replacesProductId: m.a.id, replacesQty: 1 } as never)).toThrow(/with itself/);
    expect(save({ productId: m.a.id, qty: 1, mode: "bogus" } as never)).toThrow(/adds, replaces or removes/);
    const g = new OptionService(db).save({ name: "G3", mode: "multiple", values: [{ name: "V", ingredient: { productId: m.a.id, qty: 1 } }] });
    expect(g.values[0]!.ingredient).toEqual({ mode: "add", productId: m.a.id, qty: 1, replacesProductId: null, replacesQty: 0 });
    // Leaving `ingredient` out keeps the link; null removes it.
    expect(new OptionService(db).save({ id: g.id, name: "G3", mode: "multiple", values: [{ id: g.values[0]!.id, name: "V" }] }).values[0]!.ingredient).not.toBeNull();
    expect(new OptionService(db).save({ id: g.id, name: "G3", mode: "multiple", values: [{ id: g.values[0]!.id, name: "V", ingredient: null }] }).values[0]!.ingredient).toBeNull();
  });
});
