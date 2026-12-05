import { beforeEach, describe, expect, it } from "vitest";
import { InventoryService, OptionService, OrderService, ProductService, PurchaseService, ShiftService, UserService, openDatabase, type Db } from "../src/index.js";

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

describe("catalogue option values (known gap, pinned so a change is noticed)", () => {
  it("do not use up any ingredient: option values have no ingredient link yet", () => {
    const { topping, dish } = setup();
    const g = new OptionService(db).save({ name: "Extras", mode: "multiple", values: [{ name: "Extra B", priceDeltaMinor: 100 }] });
    new OptionService(db).setItemGroups(dish.id, [g.id]);
    const o = orders.create({ type: "takeaway", userId });
    orders.addItem(o.id, { productId: dish.id, qty: 1, options: [{ groupId: g.id, valueId: g.values[0]!.id }] });
    const sale = pay(o.id);
    expect(sale.totalMinor).toBe(1_100);
    expect(onHand(topping.id)).toBe(10);
    expect(db.prepare("SELECT COUNT(*) n FROM stock_movements WHERE ref_id = ?").get(sale.id)).toEqual({ n: 0 });
  });
});
