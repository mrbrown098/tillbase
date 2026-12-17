// Synthetic demo data for a fast-food counter. Every name is made up ("Burger A", "Fries", "Cola"); no real brand,
// product or price list. Meant for testing the UI: menu with categories, sized drinks, add-ons that use stock,
// deals, recipes, purchases, a shift and a small trading day, plus a few items that are low or sold out.
//
//   npm run build -w @tillbase/core && node scripts/seed-demo-fastfood.mjs /path/to/demo.sqlite
//
// The function can also be used from code: `seedFastFood(core, db)` with `core` being the core package (or its source index).
// Everything goes through the real core services, so stock, cost and totals behave as in a live shop.
// Users: owner "Owner A" PIN 1111, cashier "Cashier A" PIN 2222. Money is in minor units (cents).
import { existsSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const DEMO_OWNER = { name: "Owner A", pin: "1111" };
export const DEMO_CASHIER = { name: "Cashier A", pin: "2222" };

export function seedFastFood(core, db) {
  const {
    ProductService, RecipeService, PurchaseService, BundleService, OptionService, CategoryService, VariantService, VariantStockService,
    SaleService, ShiftService, UserService,
  } = core;
  const products = new ProductService(db);
  const purchases = new PurchaseService(db);
  const recipes = new RecipeService(db);
  const categories = new CategoryService(db);
  const variants = new VariantService(db);
  const options = new OptionService(db);
  const bundles = new BundleService(db);
  const users = new UserService(db);

  const owner = users.create({ ...DEMO_OWNER, role: "owner" });
  const cashier = users.create({ ...DEMO_CASHIER, role: "cashier" });

  const cat = Object.fromEntries(["Burgers", "Sides", "Drinks", "Desserts", "Deals"].map((name, i) => [name, categories.save({ name, sort: i }).id]));

  // Ingredients, bought in at a real cost. Costs are per unit, in minor units.
  const ingredient = (name, unit, qty, unitCost, reorderLevel = 0) => {
    const p = products.create({ name, kind: "ingredient", unit, priceMinor: 0, costMinor: unitCost, trackStock: true, reorderLevel });
    purchases.record({ supplier: "Supplier A", items: [{ productId: p.id, qty, costMinor: Math.round(qty * unitCost) }], paidMinor: Math.round(qty * unitCost), userId: owner.id });
    return p;
  };
  const bun = ingredient("Bun", "pc", 300, 25, 50);
  const patty = ingredient("Patty", "pc", 300, 80, 50);
  const cheese = ingredient("Cheese slice", "pc", 400, 20, 50);
  const potato = ingredient("Potato", "kg", 60, 150, 10);
  const nuggets = ingredient("Chicken piece", "pc", 100, 45, 60); // deliberately low: shows in "low stock"
  const sauce = ingredient("Sauce sachet", "pc", 500, 5, 100);
  const syrup = ingredient("Cola syrup", "l", 20, 300, 5);

  const dish = (name, category, priceMinor, lines, taxRateBp = 1000) => {
    const p = products.create({ name, priceMinor, taxRateBp, categoryId: category, trackStock: false });
    recipes.set(p.id, lines);
    return p;
  };
  const burgerA = dish("Burger A", cat.Burgers, 650, [{ ingredientId: bun.id, qty: 1 }, { ingredientId: patty.id, qty: 1 }, { ingredientId: sauce.id, qty: 1 }]);
  const burgerB = dish("Burger B", cat.Burgers, 790, [{ ingredientId: bun.id, qty: 1 }, { ingredientId: patty.id, qty: 2 }, { ingredientId: cheese.id, qty: 1 }, { ingredientId: sauce.id, qty: 1 }]);
  const chickenA = dish("Chicken Bites A", cat.Burgers, 590, [{ ingredientId: nuggets.id, qty: 6 }, { ingredientId: sauce.id, qty: 1 }]);
  const fries = dish("Fries", cat.Sides, 250, [{ ingredientId: potato.id, qty: 0.15 }]);
  const cola = dish("Cola", cat.Drinks, 200, [{ ingredientId: syrup.id, qty: 0.05 }]);

  // A sized drink that keeps stock per size (bottles are bought and counted by size).
  const juice = products.create({ name: "Juice A", priceMinor: 220, taxRateBp: 1000, categoryId: cat.Drinks, trackStock: true, reorderLevel: 6 });
  const jS = variants.save({ productId: juice.id, axes: [{ axis: "Size", value: "S" }], priceMinor: 180 });
  const jM = variants.save({ productId: juice.id, axes: [{ axis: "Size", value: "M" }], priceMinor: 220 });
  const jL = variants.save({ productId: juice.id, axes: [{ axis: "Size", value: "L" }], priceMinor: 280 });
  purchases.record({ supplier: "Supplier B", items: [{ productId: juice.id, qty: 60, costMinor: 60 * 90 }], paidMinor: 0, userId: owner.id });
  new VariantStockService(db).enable(juice.id, [{ variantId: jS.id, qty: 24 }, { variantId: jM.id, qty: 24 }, { variantId: jL.id, qty: 4 }]); // L is low

  const dessert = products.create({ name: "Dessert A", priceMinor: 300, taxRateBp: 1000, categoryId: cat.Desserts, trackStock: true });
  purchases.record({ items: [{ productId: dessert.id, qty: 30, costMinor: 30 * 110 }], paidMinor: 30 * 110, userId: owner.id });
  // A sold-out item: bought and fully sold, so the POS shows it as sold out.
  const special = products.create({ name: "Dessert B", priceMinor: 350, taxRateBp: 1000, categoryId: cat.Desserts, trackStock: true });

  // Add-ons that use stock.
  const extras = options.save({
    name: "Extras", mode: "multiple", values: [
      { name: "Extra cheese", priceDeltaMinor: 60, ingredient: { mode: "add", productId: cheese.id, qty: 1 } },
      { name: "Extra patty", priceDeltaMinor: 180, ingredient: { mode: "add", productId: patty.id, qty: 1 } },
      { name: "Extra sauce", priceDeltaMinor: 0, ingredient: { mode: "add", productId: sauce.id, qty: 1 } },
    ],
  });
  options.setItemGroups(burgerA.id, [extras.id]);
  options.setItemGroups(burgerB.id, [extras.id]);

  // Deals: a combo with a choice of burger and drink, a bites combo, a dessert combo. All parts share the deal's tax rate.
  const combo = products.create({ name: "Combo A", priceMinor: 990, taxRateBp: 1000, categoryId: cat.Deals, trackStock: false });
  bundles.save(combo.id, { slots: [
    { name: "Main", choices: [{ productId: burgerA.id, isDefault: true }, { productId: burgerB.id, upchargeMinor: 120 }] },
    { name: "Side", choices: [{ productId: fries.id, isDefault: true }] },
    { name: "Drink", choices: [{ productId: cola.id, isDefault: true }] },
  ] });
  const bites = products.create({ name: "Combo B", priceMinor: 850, taxRateBp: 1000, categoryId: cat.Deals, trackStock: false });
  bundles.save(bites.id, { slots: [
    { name: "Main", choices: [{ productId: chickenA.id, isDefault: true }] },
    { name: "Side", choices: [{ productId: fries.id, isDefault: true }] },
    { name: "Drink", choices: [{ productId: cola.id, isDefault: true }] },
  ] });

  // A small trading day (today): shift open, ~30 ordinary sales, one with a deal, so reports and the owner view have something to show.
  const shift = new ShiftService(db).open(cashier.id, 5_000);
  const sales = new SaleService(db, "D1");
  const cash = [{ method: "cash", amountMinor: 1_000_000 }];
  const menu = [burgerA, burgerB, fries, cola, chickenA, dessert];
  for (let i = 0; i < 30; i++) {
    const a = menu[i % menu.length], b = menu[(i * 5 + 2) % menu.length];
    const lines = a.id === b.id ? [{ productId: a.id, qty: 2 }] : [{ productId: a.id, qty: 1 + (i % 2) }, { productId: b.id, qty: 1 }];
    sales.checkout({ shiftId: shift.id, userId: cashier.id, lines, payments: cash, requestId: `demo-sale-${String(i).padStart(4, "0")}` });
  }
  sales.checkout({ shiftId: shift.id, userId: cashier.id, lines: [{ productId: juice.id, variantId: jM.id, qty: 2 }, { productId: dessert.id, qty: 1 }], payments: cash, requestId: "demo-sale-juice" });
  const chosen = bundles.get(combo.id).slots.map((s) => ({ slotId: s.id, choiceId: s.choices.find((c) => c.isDefault).id }));
  sales.checkout({ shiftId: shift.id, userId: cashier.id, lines: [{ productId: combo.id, qty: 1, components: chosen }], payments: cash, requestId: "demo-sale-combo" });

  return { ownerId: owner.id, cashierId: cashier.id, shiftId: shift.id, itemIds: { burgerA: burgerA.id, burgerB: burgerB.id, fries: fries.id, cola: cola.id, juice: juice.id, combo: combo.id, bites: bites.id, soldOut: special.id } };
}

// Command line: node scripts/seed-demo-fastfood.mjs /path/to/demo.sqlite
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const target = process.argv[2];
  if (!target) { console.error("Usage: node scripts/seed-demo-fastfood.mjs /path/to/demo.sqlite"); process.exit(2); }
  const out = resolve(target);
  if (existsSync(out)) rmSync(out);
  const root = resolve(fileURLToPath(import.meta.url), "..", "..");
  const core = await import(pathToFileURL(resolve(root, "packages/core/dist/index.js")).href);
  const db = core.openDatabase(out);
  seedFastFood(core, db);
  db.close();
  console.log(`Demo fast-food shop written to ${out}\nOwner: ${DEMO_OWNER.name} PIN ${DEMO_OWNER.pin}; cashier: ${DEMO_CASHIER.name} PIN ${DEMO_CASHIER.pin}`);
}
