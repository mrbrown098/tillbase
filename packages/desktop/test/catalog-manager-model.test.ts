import { describe, expect, it } from "vitest";
import type { CatalogCategory, Variant } from "../shared/api";
import { categoryTree, draftFromVariant, draftToInput, emptyDraft, filterManagerItems, withDescendants } from "../renderer/src/catalog-manager-model";

const cat = (id: string, name: string, parentId: string | null = null, sort = 0, active = true): CatalogCategory => ({ id, name, parentId, sort, active });
const cats = [cat("g2", "Sample Shop", null, 2), cat("g1", "Sample Food", null, 1), cat("s1", "Sample Mains", "g1"), cat("s2", "Sample Starters", "g1", -1)];

describe("catalogue manager model", () => {
  it("orders groups with their subgroups underneath and labels them Group > Subgroup", () => {
    expect(categoryTree(cats).map((n) => [n.path, n.depth])).toEqual([
      ["Sample Food", 0], ["Sample Food > Sample Starters", 1], ["Sample Food > Sample Mains", 1], ["Sample Shop", 0],
    ]);
  });

  it("survives a loop and an orphan in bad data", () => {
    const bad = [cat("a", "A", "b"), cat("b", "B", "a"), cat("o", "Orphan", "missing")];
    const tree = categoryTree(bad);
    expect(tree.map((n) => n.category.id)).toContain("o");
    expect(tree.length).toBeLessThanOrEqual(3);
  });

  it("finds a group and everything under it", () => {
    expect([...withDescendants(cats, "g1")].sort()).toEqual(["g1", "s1", "s2"]);
    expect([...withDescendants(cats, "s1")]).toEqual(["s1"]);
  });

  it("filters by search, group (with subgroups) and archived", () => {
    const items = [
      { id: "1", name: "Sample Soup", sku: "S-1", barcode: null, categoryId: "s2", active: true },
      { id: "2", name: "Sample Shirt", sku: null, barcode: "123", categoryId: "g2", active: true },
      { id: "3", name: "Sample Old", sku: null, barcode: null, categoryId: null, active: false },
    ];
    const f = (o: Partial<{ query: string; categoryId: string; showArchived: boolean }>) =>
      filterManagerItems(items, cats, { query: "", categoryId: "", showArchived: false, ...o }).map((i) => i.id);
    expect(f({})).toEqual(["1", "2"]);
    expect(f({ showArchived: true })).toEqual(["1", "2", "3"]);
    expect(f({ categoryId: "g1" })).toEqual(["1"]);
    expect(f({ categoryId: "none", showArchived: true })).toEqual(["3"]);
    expect(f({ query: "s-1" })).toEqual(["1"]);
    expect(f({ query: "123" })).toEqual(["2"]);
  });

  it("turns what was typed into a size, or says what is wrong", () => {
    const d = { ...emptyDraft(), value: "Large", price: "450.50", cost: "200", sku: " L-1 " };
    expect(draftToInput("p1", d)).toEqual({
      input: { productId: "p1", axes: [{ axis: "Size", value: "Large" }], priceMinor: 45050, costMinor: 20000, sku: "L-1", barcode: null },
    });
    expect(draftToInput("p1", { ...d, value: " " })).toHaveProperty("error");
    expect(draftToInput("p1", { ...d, price: "abc" })).toMatchObject({ error: expect.stringMatching(/price/i) });
    expect(draftToInput("p1", { ...d, price: "-5" })).toHaveProperty("error");
    expect(draftToInput("p1", { ...d, cost: "x" })).toHaveProperty("error");
    expect(draftToInput("p1", { ...d, cost: "" })).toMatchObject({ input: { costMinor: 0 } });
  });

  it("edits an existing size and keeps its other choices", () => {
    const v: Variant = { id: "v1", productId: "p1", name: "Large / Hot", sku: null, barcode: null, priceMinor: 70000, costMinor: 0, axes: [{ axis: "Size", value: "Large" }, { axis: "Temp", value: "Hot" }], sort: 0, active: true, available: true };
    expect(draftFromVariant(v)).toMatchObject({ id: "v1", axis: "Size", value: "Large", price: "700.00" });
    const d = { ...draftFromVariant(v), price: "750" };
    const r = draftToInput("p1", d, v);
    expect(r).toMatchObject({ input: { id: "v1", priceMinor: 75000, axes: [{ axis: "Size", value: "Large" }, { axis: "Temp", value: "Hot" }] } });
  });
});
