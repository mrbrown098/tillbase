import { beforeEach, describe, expect, it } from "vitest";
import { InventoryService, OptionService, loadPosCatalog, openDatabase, type Db } from "@tillbase/core";
import { createHandlers } from "../electron/handlers";
import { errorCodeOf, type TillbaseApi } from "../shared/api";

let api: TillbaseApi;
let db: Db;

beforeEach(async () => {
  db = openDatabase(":memory:");
  api = createHandlers(db, "T1", () => 1_000_000);
  await api.setupOwner("Boss", "1111");
  await api.openShift(10_000);
});

async function setupMenu() {
  const item = await api.createProduct({ name: "Item A", priceMinor: 1_000, taxRateBp: 1_000, trackStock: false });
  const small = await api.saveVariant({ productId: item.id, axes: [{ axis: "Size", value: "S" }], priceMinor: 800 });
  const large = await api.saveVariant({ productId: item.id, axes: [{ axis: "Size", value: "L" }], priceMinor: 1_400 });
  const extras = await api.saveOptionGroup({ name: "Extras", mode: "multiple", values: [{ name: "Extra A", priceDeltaMinor: 150 }, { name: "Extra B", priceDeltaMinor: 0 }] });
  await api.setItemOptionGroups(item.id, [extras.id]);
  return { item, small, large, extras };
}

describe("quoteItem", () => {
  it("is the price checkout charges: variant, options, tax and rounding", async () => {
    const { item, large, extras } = await setupMenu();
    const selections = [{ groupId: extras.id, valueId: extras.values[0]!.id, qty: 2 }];
    const q = await api.quoteItem({ productId: item.id, variantId: large.id, qty: 3, selections });
    expect(q).toMatchObject({ unitBaseMinor: 1_400, optionsPerUnitMinor: 300, unitPriceMinor: 1_700, grossMinor: 5_100, taxMinor: 510, totalMinor: 5_610 });
    const { sale } = await api.checkout({
      lines: [{ productId: item.id, variantId: large.id, qty: 3, options: selections, unitPriceMinor: q.unitPriceMinor }],
      payments: [{ method: "cash", amountMinor: q.totalMinor }],
    });
    expect(sale.totalMinor).toBe(q.totalMinor);
    expect(sale.items[0]!.unitPriceMinor).toBe(q.unitPriceMinor);
  });

  it("reports the contract error codes, and never trusts a missing variant", async () => {
    const { item, large, extras } = await setupMenu();
    const err = async (p: Promise<unknown>) => errorCodeOf(String(await p.then(() => "", (e: Error) => e.message)));
    expect(await err(api.quoteItem({ productId: item.id, variantId: null, qty: 1, selections: [] }))).toBe("VARIANT_REQUIRED");
    expect(await err(api.quoteItem({ productId: item.id, variantId: large.id, qty: 0, selections: [] }))).toBe("INVALID_QTY");
    expect(await err(api.quoteItem({ productId: "nope", variantId: null, qty: 1, selections: [] }))).toBe("PRODUCT_NOT_FOUND");
    expect(await err(api.quoteItem({ productId: item.id, variantId: large.id, qty: 1, selections: [{ groupId: extras.id, valueId: "nope" }] }))).toBe("OPTION_NOT_FOUND");
  });

  it("needs the sell permission, and the discount permission for a discount", async () => {
    const { item, large } = await setupMenu();
    await api.createStaff({ name: "Cy", pin: "2222", role: "cashier" });
    const cy = (await api.loginUsers()).find((u) => u.name === "Cy")!;
    await api.logout();
    await expect(api.quoteItem({ productId: item.id, variantId: large.id, qty: 1, selections: [] })).rejects.toThrow();
    await expect(api.posCatalog()).rejects.toThrow();
    await api.login(cy.id, "2222");
    await expect(api.quoteItem({ productId: item.id, variantId: large.id, qty: 1, selections: [] })).resolves.toMatchObject({ totalMinor: 1_540 });
    await expect(api.quoteItem({ productId: item.id, variantId: large.id, qty: 1, selections: [], discount: { kind: "percent", basisPoints: 1_000 } })).rejects.toThrow(/permission/);
  });
});

describe("posCatalog", () => {
  it("lists sellable items with variants, option groups and availability, and leaves out archived things", async () => {
    const { item, small, extras } = await setupMenu();
    const plain = await api.createProduct({ name: "Item B", priceMinor: 500, trackStock: false });
    const gone = await api.createProduct({ name: "Item C", priceMinor: 500, trackStock: false });
    await api.archiveItem(gone.id);
    await api.setVariantActive(small.id, false);
    const cat = await api.posCatalog();
    expect(cat.items.map((i) => i.name)).toEqual(["Item A", "Item B"]);
    const a = cat.items[0]!;
    expect(a).toMatchObject({ id: item.id, hasVariants: true, available: true, taxRateBp: 1_000 });
    expect(a.variants.map((v) => [v.name, v.priceMinor])).toEqual([["L", 1_400]]);
    expect(a.optionGroups.map((g) => [g.name, g.mode, g.values.map((v) => v.name)])).toEqual([["Extras", "multiple", ["Extra A", "Extra B"]]]);
    expect(a.optionGroups[0]!.id).toBe(extras.id);
    expect(cat.items[1]).toMatchObject({ id: plain.id, hasVariants: false, variants: [], optionGroups: [] });
  });

  it("gives every item the same groups as the option service does (own groups first, then the category's and its parents')", async () => {
    const parent = await api.saveCatalogCategory({ name: "Group A" });
    const child = await api.saveCatalogCategory({ name: "Group B", parentId: parent.id });
    const g1 = await api.saveOptionGroup({ name: "One", mode: "single", values: [{ name: "x" }] });
    const g2 = await api.saveOptionGroup({ name: "Two", mode: "single", values: [{ name: "y" }] });
    const g3 = await api.saveOptionGroup({ name: "Three", mode: "single", values: [{ name: "z" }] });
    await api.setCategoryOptionGroups(parent.id, [g3.id, g1.id]);
    await api.setCategoryOptionGroups(child.id, [g2.id]);
    const item = await api.createProduct({ name: "Item A", priceMinor: 100, trackStock: false, categoryId: child.id });
    await api.setItemOptionGroups(item.id, [g1.id]);
    await api.setOptionGroupActive(g3.id, false);
    const fromPos = loadPosCatalog(db).items.find((i) => i.id === item.id)!.optionGroups.map((g) => g.id);
    expect(fromPos).toEqual(new OptionService(db).effectiveGroups(item.id).map((g) => g.id));
    expect(fromPos).toEqual([g1.id, g2.id]);
  });

  it("shows stock and sold-out state", async () => {
    const p = await api.createProduct({ name: "Item A", priceMinor: 100, trackStock: true });
    new InventoryService(db).adjust(p.id, 7, "purchase");
    await api.saveItemCatalog(p.id, { available: false });
    expect((await api.posCatalog()).items[0]).toMatchObject({ trackStock: true, stock: 7, available: false });
  });

  it("stays quick with 5,000 items that have variants and options", async () => {
    const g = await api.saveOptionGroup({ name: "Extras", mode: "multiple", values: [{ name: "Extra A", priceDeltaMinor: 100 }] });
    const now = new Date().toISOString();
    db.transaction(() => {
      const ins = db.prepare("INSERT INTO products (id, kind, name, unit, price_minor, cost_minor, avg_cost, tax_rate_bp, track_stock, reorder_level, active, created_at, updated_at, is_system, has_variants) VALUES (?, 'product', ?, 'pcs', 100, 0, 0, 0, 0, 0, 1, ?, ?, 0, 1)");
      const vin = db.prepare("INSERT INTO variants (id, product_id, name, price_minor, axis_key, axes_json, sort, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)");
      const link = db.prepare("INSERT INTO item_option_groups (product_id, group_id, sort) VALUES (?,?,0)");
      for (let i = 0; i < 5_000; i++) {
        const id = `p${i}`;
        ins.run(id, `Item ${String(i).padStart(5, "0")}`, now, now);
        for (const s of ["S", "M", "L"]) vin.run(`${id}${s}`, id, s, 100, `[["size","${s.toLowerCase()}"]]`, JSON.stringify([{ axis: "Size", value: s }]), 0, now, now);
        link.run(id, g.id);
      }
    })();
    const t = performance.now();
    const cat = await api.posCatalog();
    const ms = performance.now() - t;
    expect(cat.items.length).toBe(5_000);
    expect(cat.items[0]!.variants.length).toBe(3);
    expect(ms).toBeLessThan(1_500);
  });
});
