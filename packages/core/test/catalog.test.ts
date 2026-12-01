import { beforeEach, describe, expect, it } from "vitest";
import {
  CategoryService, ItemCatalogService, OptionService, PriceToolsService, ProductService, TemplateService, VariantService, gridCombinations, openDatabase, type Db,
} from "../src/index.js";

let db: Db;
let products: ProductService;
let cats: CategoryService;
let options: OptionService;
let variants: VariantService;
let items: ItemCatalogService;
let templates: TemplateService;
let tools: PriceToolsService;

beforeEach(() => {
  db = openDatabase(":memory:");
  products = new ProductService(db);
  cats = new CategoryService(db);
  options = new OptionService(db);
  variants = new VariantService(db);
  items = new ItemCatalogService(db);
  templates = new TemplateService(db);
  tools = new PriceToolsService(db);
});

const item = (name: string, priceMinor = 1_000, extra: Record<string, unknown> = {}) => products.create({ name, priceMinor, taxRateBp: 0, trackStock: false, ...extra }).id;
const size = (v: string) => [{ axis: "Size", value: v }];

describe("categories", () => {
  it("nests, refuses loops and too much depth, keeps names unique, and archives without touching items", () => {
    const a = cats.save({ name: "Group A" });
    const b = cats.save({ name: "Group B", parentId: a.id });
    const c = cats.save({ name: "Group C", parentId: b.id });
    expect(cats.descendantIds(a.id).sort()).toEqual([a.id, b.id, c.id].sort());
    expect(cats.ancestorIds(c.id)).toEqual([c.id, b.id, a.id]);
    expect(() => cats.save({ id: a.id, name: "Group A", parentId: c.id })).toThrow(/inside itself/);
    expect(() => cats.save({ name: "group a" })).toThrow(/already used/i);
    expect(() => cats.save({ name: "Orphan", parentId: "nope" })).toThrow(/parent category was not found/);
    const d = cats.save({ name: "D", parentId: c.id }); // the fourth level
    expect(() => cats.save({ name: "E", parentId: d.id })).toThrow(/at most 4 levels/);
    const p = item("Item A", 500, { categoryId: b.id });
    cats.setActive(b.id, false);
    expect(cats.list().map((x) => x.name)).not.toContain("Group B");
    expect(cats.list(true).map((x) => x.name)).toContain("Group B");
    expect(products.get(p)!.active).toBe(true);
    expect(cats.setActive(b.id, true).active).toBe(true);
  });
});

describe("option groups", () => {
  it("validates pick-one and pick-several rules and keeps choice names unique per group", () => {
    expect(() => options.save({ name: "Size", mode: "single", required: true, minSelect: 2 })).toThrow(/more than one/);
    expect(() => options.save({ name: "Extras", mode: "multiple", minSelect: 1 })).toThrow(/must be marked required/);
    expect(() => options.save({ name: "Extras", mode: "multiple", required: true, minSelect: 3, maxSelect: 2 })).toThrow(/cannot be less than the minimum/);
    expect(() => options.save({ name: "Size", mode: "single", required: true })).toThrow(/needs at least 1 choice/);
    const g = options.save({ name: "Size", mode: "single", required: true, values: [{ name: "Small" }, { name: "Large", priceDeltaMinor: 200 }, { name: "Mini", priceDeltaMinor: -50 }] });
    expect(g).toMatchObject({ mode: "single", required: true, minSelect: 1, maxSelect: 1 });
    expect(g.values.map((v) => [v.name, v.priceDeltaMinor])).toEqual([["Large", 200], ["Mini", -50], ["Small", 0]]);
    expect(() => options.save({ id: g.id, name: "Size", mode: "single", required: true, values: [{ name: "small" }] })).toThrow(/already used/);
    expect(() => options.save({ name: "SIZE", mode: "single" })).toThrow(/already used/);
    expect(() => options.save({ name: "Bad", mode: "multiple", values: [{ name: "X", priceDeltaMinor: 1.5 }] })).toThrow(/whole amount/);
  });

  it("changes values in place, archives them, and will not leave a required group with too few choices", () => {
    const g = options.save({ name: "Extras", mode: "multiple", required: true, minSelect: 2, maxSelect: 3, values: [{ name: "One" }, { name: "Two" }] });
    const [one, two] = g.values;
    expect(() => options.save({ id: g.id, name: "Extras", mode: "multiple", required: true, minSelect: 2, maxSelect: 3, values: [{ id: two!.id, name: "Two", active: false }] })).toThrow(/needs at least 2 choices/);
    // the failed save left nothing half done
    expect(options.get(g.id)!.values.every((v) => v.active)).toBe(true);
    const g2 = options.save({ id: g.id, name: "Extras", mode: "multiple", required: true, minSelect: 2, maxSelect: 3, values: [{ id: one!.id, name: "One", priceDeltaMinor: 75, available: false }, { name: "Three" }] });
    expect(g2.values.find((v) => v.id === one!.id)).toMatchObject({ priceDeltaMinor: 75, available: false });
    expect(g2.values).toHaveLength(3);
    expect(() => options.save({ id: g.id, name: "Extras", mode: "multiple", required: true, minSelect: 2, values: [{ id: "someone-elses", name: "Z" }] })).toThrow(/does not belong/);
  });

  it("applies an item's own groups first, then its category's and those above it, once each, skipping archived ones", () => {
    const top = cats.save({ name: "Top" });
    const sub = cats.save({ name: "Sub", parentId: top.id });
    const gOwn = options.save({ name: "Own", mode: "single", values: [{ name: "a" }] });
    const gSub = options.save({ name: "FromSub", mode: "multiple", values: [{ name: "a" }] });
    const gTop = options.save({ name: "FromTop", mode: "multiple", values: [{ name: "a" }] });
    const gOld = options.save({ name: "Old", mode: "multiple", values: [{ name: "a" }] });
    options.setCategoryGroups(top.id, [gTop.id, gOld.id, gOwn.id]);
    options.setCategoryGroups(sub.id, [gSub.id]);
    const p = item("Item A", 100, { categoryId: sub.id });
    options.setItemGroups(p, [gOwn.id]);
    expect(options.effectiveGroups(p).map((g) => g.name)).toEqual(["Own", "FromSub", "FromTop", "Old"]);
    options.setActive(gOld.id, false);
    expect(options.effectiveGroups(p).map((g) => g.name)).toEqual(["Own", "FromSub", "FromTop"]);
    options.setItemGroups(p, []);
    expect(options.effectiveGroups(p).map((g) => g.name)).toEqual(["FromSub", "FromTop", "Own"]);
    expect(() => options.setItemGroups(p, [gOwn.id, gOwn.id])).toThrow(/twice/);
    expect(() => options.setItemGroups(p, ["nope"])).toThrow(/not found/);
    expect(() => options.setItemGroups("nope", [])).toThrow(/Item not found/);
  });
});

describe("variants", () => {
  it("adds each combination once however it is typed, and keeps has_variants in step", () => {
    const p = item("Item A", 1_000);
    expect(items.get(p)!.hasVariants).toBe(false);
    const s = variants.save({ productId: p, axes: [{ axis: "Size", value: "S" }, { axis: "Colour", value: "Red" }], priceMinor: 1_200 });
    expect(s.name).toBe("Red / S");
    expect(s.axes).toEqual([{ axis: "Colour", value: "Red" }, { axis: "Size", value: "S" }]);
    expect(items.get(p)!.hasVariants).toBe(true);
    expect(() => variants.save({ productId: p, axes: [{ axis: " size ", value: "s" }, { axis: "COLOUR", value: " red" }], priceMinor: 1 })).toThrow(/already has a variant/);
    expect(() => variants.save({ productId: p, axes: size("M"), priceMinor: 1 })).toThrow(/differ in the same ways/);
    expect(variants.findByAxes(p, [{ axis: "colour", value: "RED" }, { axis: "size", value: "s" }])!.id).toBe(s.id);
    variants.setActive(s.id, false);
    expect(items.get(p)!.hasVariants).toBe(false);
    variants.setActive(s.id, true);
    expect(items.get(p)!.hasVariants).toBe(true);
  });

  it("checks money, codes and axes", () => {
    const p = item("Item A");
    const q = item("Item B", 100, { sku: "SKU-B", barcode: "111" });
    expect(() => variants.save({ productId: p, axes: size("S"), priceMinor: -1 })).toThrow(/whole amount/);
    expect(() => variants.save({ productId: p, axes: size("S"), priceMinor: 10.5 })).toThrow(/whole amount/);
    expect(() => variants.save({ productId: p, axes: [], priceMinor: 1 })).toThrow(/at least one/);
    expect(() => variants.save({ productId: p, axes: [{ axis: "Size", value: "S" }, { axis: "size", value: "M" }], priceMinor: 1 })).toThrow(/used twice/);
    expect(() => variants.save({ productId: p, axes: size("S"), priceMinor: 1, sku: "SKU-B" })).toThrow(/SKU "SKU-B" is already used/);
    expect(() => variants.save({ productId: p, axes: size("S"), priceMinor: 1, barcode: "111" })).toThrow(/barcode "111" is already used/);
    const ok = variants.save({ productId: p, axes: size("S"), priceMinor: 1, sku: "V-1" });
    expect(() => variants.save({ productId: q, axes: size("S"), priceMinor: 1, sku: "V-1" })).toThrow(/already used/);
    // changing a variant keeps its own code
    expect(variants.save({ id: ok.id, productId: p, axes: size("S"), priceMinor: 2, sku: "V-1" }).priceMinor).toBe(2);
    expect(() => variants.save({ productId: "nope", axes: size("S"), priceMinor: 1 })).toThrow(/Item not found/);
  });
});

describe("item fields, archive, duplicate", () => {
  it("sets how an item is sold and its attributes, and rejects unknown values", () => {
    const p = item("Item A");
    expect(items.setFields(p, { sellType: "made_to_order", available: false, attributes: { Material: " Cotton " } })).toMatchObject({ sellType: "made_to_order", available: false, attributes: { Material: "Cotton" } });
    expect(() => items.setFields(p, { sellType: "bundle" as never })).toThrow(/Unknown way of selling/);
    expect(() => items.setFields(p, { attributes: { Colour: 5 as never } })).toThrow(/must be text/);
    expect(() => items.setFields("nope", {})).toThrow(/Item not found/);
  });

  it("archives and restores without losing anything", () => {
    const p = item("Item A");
    variants.save({ productId: p, axes: size("S"), priceMinor: 1 });
    expect(items.archive(p).active).toBe(false);
    expect(products.get(p)!.active).toBe(false);
    expect(variants.list(p)).toHaveLength(1);
    expect(items.restore(p).active).toBe(true);
  });

  it("duplicates the setup but not stock, codes or history", () => {
    const cat = cats.save({ name: "Group A" });
    const g = options.save({ name: "Extras", mode: "multiple", values: [{ name: "x" }] });
    const p = item("Item A", 1_500, { categoryId: cat.id, sku: "SKU-A", barcode: "999" });
    options.setItemGroups(p, [g.id]);
    items.setFields(p, { sellType: "made_to_order", attributes: { Note: "n" } });
    variants.save({ productId: p, axes: size("S"), priceMinor: 1_600, sku: "VS", sort: 1 });
    variants.save({ productId: p, axes: size("M"), priceMinor: 1_700, active: false, sort: 2 });
    const r = items.duplicate(p, { name: "Item A copy" });
    expect(r.variants).toBe(2);
    const copy = products.get(r.productId)!;
    expect(copy).toMatchObject({ name: "Item A copy", priceMinor: 1_500, categoryId: cat.id, sku: null, barcode: null, active: true });
    expect(items.get(r.productId)).toMatchObject({ sellType: "made_to_order", attributes: { Note: "n" }, hasVariants: true });
    expect(options.directGroupIds(r.productId)).toEqual([g.id]);
    const vs = variants.list(r.productId, true);
    expect(vs.map((v) => [v.name, v.priceMinor, v.sku, v.active])).toEqual([["S", 1_600, null, true], ["M", 1_700, null, false]]);
    expect(items.duplicate(p, { withVariants: false, withOptions: false }).variants).toBe(0);
    expect(products.get(p)!.name).toBe("Item A");
    expect(() => items.duplicate("nope")).toThrow(/Item not found/);
  });
});

describe("item templates", () => {
  it("saves, changes and archives templates and checks their groups", () => {
    const g = options.save({ name: "Extras", mode: "multiple", values: [{ name: "x" }] });
    const t = templates.save({ name: "Template A", sellType: "standard", axes: ["Size", "Colour"], optionGroupIds: [g.id], attributes: { Material: "" } });
    expect(t).toMatchObject({ axes: ["Size", "Colour"], optionGroupIds: [g.id], active: true });
    expect(() => templates.save({ name: "template a" })).toThrow(/already used/);
    expect(() => templates.save({ name: "T2", axes: ["Size", "size"] })).toThrow(/listed twice/);
    expect(() => templates.save({ name: "T3", optionGroupIds: ["nope"] })).toThrow(/not found/);
    expect(templates.save({ id: t.id, name: "Template A", sellType: "service" }).sellType).toBe("service");
    expect(templates.setActive(t.id, false).active).toBe(false);
    expect(templates.list()).toHaveLength(0);
    expect(templates.list(true)).toHaveLength(1);
  });
});

describe("bulk price edit", () => {
  const prices = () => (db.prepare("SELECT name, price_minor AS p FROM products WHERE is_system = 0 ORDER BY name").all() as { name: string; p: number }[]).map((r) => [r.name, r.p]);

  it("changes by percent, amount or a set price, with rounding, and the preview is exactly what is applied", () => {
    const cat = cats.save({ name: "Group A" });
    const sub = cats.save({ name: "Group B", parentId: cat.id });
    item("Item A", 1_000, { categoryId: cat.id });
    item("Item B", 1_999, { categoryId: sub.id });
    item("Item C", 500);
    const input = { categoryId: cat.id, change: { mode: "percent", basisPoints: 1_000 } as const, roundTo: 5 };
    const pre = tools.previewBulk(input);
    expect(prices()).toEqual([["Item A", 1_000], ["Item B", 1_999], ["Item C", 500]]); // preview saved nothing
    expect(pre.rows.map((r) => [r.name, r.fromMinor, r.toMinor])).toEqual([["Item A", 1_000, 1_100], ["Item B", 1_999, 2_200]]); // 2198.9 -> 2200
    const applied = tools.applyBulk(input);
    expect(applied).toEqual(pre);
    expect(prices()).toEqual([["Item A", 1_100], ["Item B", 2_200], ["Item C", 500]]);
    expect(tools.applyBulk({ categoryId: cat.id, includeSubcategories: false, change: { mode: "amount", deltaMinor: -100 } }).changedCount).toBe(1);
    expect(prices()[0]).toEqual(["Item A", 1_000]);
    expect(prices()[1]).toEqual(["Item B", 2_200]);
    tools.applyBulk({ productIds: [products.list().find((x) => x.name === "Item C")!.id], change: { mode: "set", priceMinor: 750 } });
    expect(prices()[2]).toEqual(["Item C", 750]);
  });

  it("changes variant prices (not the item's) for items that have variants, and skips archived items", () => {
    const a = item("Item A", 1_000);
    const b = item("Item B", 1_000);
    variants.save({ productId: a, axes: size("S"), priceMinor: 1_000, sort: 1 });
    variants.save({ productId: a, axes: size("M"), priceMinor: 2_000, sort: 2 });
    items.archive(b);
    const r = tools.applyBulk({ productIds: [a, b], change: { mode: "percent", basisPoints: -5_000 } });
    expect(r.rows.map((x) => [x.kind, x.fromMinor, x.toMinor])).toEqual([["variant", 1_000, 500], ["variant", 2_000, 1_000]]);
    expect(products.get(a)!.priceMinor).toBe(1_000);
    expect(products.get(b)!.priceMinor).toBe(1_000);
    expect(tools.previewBulk({ productIds: [a, b], includeArchived: true, change: { mode: "amount", deltaMinor: 0 } }).rows).toHaveLength(3);
  });

  it("changes nothing at all when any price would go below zero", () => {
    item("Item A", 1_000);
    item("Item B", 100);
    const input = { productIds: products.list().filter((p) => p.kind === "product").map((p) => p.id), change: { mode: "amount", deltaMinor: -500 } } as const;
    const pre = tools.previewBulk(input);
    expect(pre.errorCount).toBe(1);
    expect(pre.rows.find((r) => r.error)).toMatchObject({ name: "Item B", toMinor: -400 });
    expect(() => tools.applyBulk(input)).toThrow(/would go below zero.*Nothing was changed/);
    expect(prices()).toEqual([["Item A", 1_000], ["Item B", 100]]);
  });

  it("rejects bad requests", () => {
    const a = item("Item A");
    expect(() => tools.previewBulk({ change: { mode: "set", priceMinor: 1 } })).toThrow(/Choose which items/);
    expect(() => tools.previewBulk({ productIds: [a], change: { mode: "percent", basisPoints: -10_000 } })).toThrow(/100% or more/);
    expect(() => tools.previewBulk({ productIds: [a], change: { mode: "amount", deltaMinor: 1.5 } })).toThrow(/whole amount/);
    expect(() => tools.previewBulk({ productIds: [a], change: { mode: "set", priceMinor: -1 } })).toThrow(/whole amount/);
    expect(() => tools.previewBulk({ productIds: [a], change: { mode: "set", priceMinor: 1 }, roundTo: 0 })).toThrow(/1 or more/);
    expect(() => tools.previewBulk({ productIds: ["nope"], change: { mode: "set", priceMinor: 1 } })).toThrow(/not found/);
    expect(() => tools.previewBulk({ categoryId: "nope", change: { mode: "set", priceMinor: 1 } })).toThrow(/Category not found/);
  });

  it("property: new prices are whole numbers, never below zero, and never move the wrong way", () => {
    let seed = 12345;
    const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n);
    for (let i = 0; i < 300; i++) {
      const from = rnd(5_000_000);
      const bp = rnd(30_000) - 5_000; // -50% .. +250%
      const step = [1, 1, 5, 10, 100][rnd(5)]!;
      const id = item(`Item ${i}`, from);
      const row = tools.previewBulk({ productIds: [id], change: { mode: "percent", basisPoints: bp }, roundTo: step }).rows[0]!;
      expect(Number.isInteger(row.toMinor)).toBe(true);
      expect(row.toMinor).toBeGreaterThanOrEqual(0);
      expect(row.toMinor % step).toBe(0);
      const exact = (from * (10_000 + bp)) / 10_000;
      expect(Math.abs(row.toMinor - exact)).toBeLessThanOrEqual(step / 2 + 0.5 + 1e-6);
      if (bp >= 0 && step === 1) expect(row.toMinor).toBeGreaterThanOrEqual(from);
      if (bp <= 0 && step === 1) expect(row.toMinor).toBeLessThanOrEqual(from);
    }
  });
});

describe("price grid", () => {
  it("lists every combination and refuses an unmanageable number", () => {
    const combos = gridCombinations([{ axis: "Size", values: ["S", "M"] }, { axis: "Colour", values: ["Red", "Blue", "Green"] }]);
    expect(combos).toHaveLength(6);
    expect(combos[0]).toEqual([{ axis: "Size", value: "S" }, { axis: "Colour", value: "Red" }]);
    expect(() => gridCombinations([])).toThrow(/at least one axis/);
    expect(() => gridCombinations([{ axis: "Size", values: [] }])).toThrow(/at least one value/);
    const many = Array.from({ length: 30 }, (_, i) => String(i));
    expect(() => gridCombinations([{ axis: "A", values: many }, { axis: "B", values: many }])).toThrow(/more than 500/);
  });

  it("previews and applies the same result, leaving nothing behind after a preview", () => {
    const p = item("Item A", 1_000);
    variants.save({ productId: p, axes: size("S"), priceMinor: 1_000 });
    variants.save({ productId: p, axes: size("M"), priceMinor: 1_200 });
    const rows = [
      { axes: size("S"), priceMinor: 1_000 }, // same
      { axes: size("M"), priceMinor: 1_300 }, // update
      { axes: size("L"), priceMinor: 1_500, costMinor: 700 }, // create
    ];
    const snapshot = () => JSON.stringify(variants.list(p, true));
    const before = snapshot();
    const pre = tools.previewGrid(p, rows);
    expect(snapshot()).toBe(before);
    expect(pre).toMatchObject({ created: 1, updated: 1, unchanged: 1, errorCount: 0 });
    expect(pre.rows.map((r) => [r.name, r.action, r.fromPriceMinor, r.toPriceMinor])).toEqual([["S", "unchanged", 1_000, 1_000], ["M", "update", 1_200, 1_300], ["L", "create", null, 1_500]]);
    const done = tools.applyGrid(p, rows);
    expect(done).toEqual(pre);
    expect(variants.list(p, true).map((v) => [v.name, v.priceMinor, v.costMinor])).toEqual([["L", 1_500, 700], ["M", 1_300, 0], ["S", 1_000, 0]]);
    expect(variants.findByAxes(p, size("L"))!.costMinor).toBe(700);
    expect(tools.applyGrid(p, rows)).toMatchObject({ created: 0, updated: 0, unchanged: 3 });
  });

  it("reports row problems and applies nothing when there is one", () => {
    const p = item("Item A", 1_000);
    variants.save({ productId: p, axes: size("S"), priceMinor: 1_000 });
    const rows = [
      { axes: size("M"), priceMinor: 1_200 },
      { axes: size("m"), priceMinor: 1_300 }, // same combination again
      { axes: size("L"), priceMinor: -5 },
      { axes: [{ axis: "Colour", value: "Red" }], priceMinor: 1 }, // different axes
    ];
    const pre = tools.previewGrid(p, rows);
    expect(pre.errorCount).toBe(3);
    expect(pre.rows[1]!.error).toMatch(/listed twice/);
    expect(pre.rows[2]!.error).toMatch(/whole amount/);
    expect(pre.rows[3]!.error).toMatch(/same ways/);
    expect(() => tools.applyGrid(p, rows)).toThrow(/3 rows have a problem.*Nothing was changed/);
    expect(variants.list(p, true)).toHaveLength(1);
    expect(() => tools.previewGrid(p, [])).toThrow(/grid is empty/);
    expect(() => tools.previewGrid("nope", rows)).toThrow(/Item not found/);
  });
});
