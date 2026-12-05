import { beforeEach, describe, expect, it } from "vitest";
import { lookupCode, openDatabase, searchItems, type Db } from "@tillbase/core";
import { createHandlers } from "../electron/handlers";
import type { TillbaseApi } from "../shared/api";

let api: TillbaseApi;
let db: Db;
let itemA: string;
let itemB: string;
let sizeS: string;
let sizeL: string;

beforeEach(async () => {
  db = openDatabase(":memory:");
  api = createHandlers(db, "T1", () => 1_000_000);
  await api.setupOwner("Boss", "1111");
  const a = await api.createProduct({ name: "Item A", priceMinor: 1_000, trackStock: false, sku: "A-0", barcode: "1000" });
  const b = await api.createProduct({ name: "Item B", priceMinor: 500, trackStock: false, barcode: "2000" });
  itemA = a.id;
  itemB = b.id;
  const s = await api.saveVariant({ productId: itemB, axes: [{ axis: "Size", value: "S" }], priceMinor: 400, sku: "B-S", barcode: "2001" });
  const l = await api.saveVariant({ productId: itemB, axes: [{ axis: "Size", value: "L" }], priceMinor: 700, sku: "B-L", barcode: "2002" });
  sizeS = s.id;
  sizeL = l.id;
});

describe("codes resolve to the item and the variant", () => {
  it("finds a variant by its barcode or SKU and returns item and variant", async () => {
    const byBarcode = await api.lookupCode("2002");
    expect(byBarcode).toMatchObject({ matchedOn: "barcode", product: { id: itemB, name: "Item B" }, variant: { id: sizeL, name: "L", priceMinor: 700 } });
    const bySku = await api.lookupCode("  B-S ");
    expect(bySku).toMatchObject({ matchedOn: "sku", product: { id: itemB }, variant: { id: sizeS } });
  });

  it("finds a plain item by barcode or SKU with no variant", async () => {
    expect(await api.lookupCode("1000")).toMatchObject({ product: { id: itemA }, variant: null, matchedOn: "barcode" });
    expect(await api.lookupCode("A-0")).toMatchObject({ product: { id: itemA }, variant: null, matchedOn: "sku" });
  });

  it("returns the item alone when only the item's own code is scanned (the till then asks which variant)", async () => {
    expect(await api.lookupCode("2000")).toMatchObject({ product: { id: itemB }, variant: null });
  });

  it("returns null for an unknown code, and ignores archived variants and archived items", async () => {
    expect(await api.lookupCode("9999")).toBeNull();
    expect(await api.lookupCode("")).toBeNull();
    await api.setVariantActive(sizeL, false);
    expect(await api.lookupCode("2002")).toBeNull();
    await api.archiveItem(itemA);
    expect(await api.lookupCode("1000")).toBeNull();
  });

  it("findByBarcode now finds the item behind a variant's barcode", async () => {
    expect((await api.findByBarcode("2002"))?.id).toBe(itemB);
    expect((await api.findByBarcode("1000"))?.id).toBe(itemA);
    expect(await api.findByBarcode("9999")).toBeNull();
  });

  it("a scanned variant prices through quoteItem", async () => {
    const m = (await api.lookupCode("2002"))!;
    const q = await api.quoteItem({ productId: m.product.id, variantId: m.variant!.id, qty: 2, selections: [] });
    expect(q.totalMinor).toBe(1_400);
  });
});

describe("search returns items and variants", () => {
  it("lists an item once when its own fields match, and a variant when its fields are needed", async () => {
    expect(searchItems(db, "item b").map((m) => [m.productId, m.variantId])).toEqual([[itemB, null]]);
    expect(searchItems(db, "item b l").map((m) => [m.productId, m.variantId])).toEqual([[itemB, sizeL]]);
    expect(searchItems(db, "b-s").map((m) => [m.productId, m.variantId])).toEqual([[itemB, sizeS]]);
    expect(searchItems(db, "2001").map((m) => [m.productId, m.variantId])).toEqual([[itemB, sizeS]]);
  });

  it("matches words in any order, and percent and underscore are plain characters", async () => {
    expect(searchItems(db, "l item").map((m) => m.variantId)).toEqual([sizeL]);
    expect(searchItems(db, "%")).toEqual([]);
    expect(searchItems(db, "   ")).toEqual([]);
  });

  it("searchItems and searchProducts both find an item through a variant", async () => {
    const r = await api.searchItems("b-l");
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ product: { id: itemB }, variant: { id: sizeL } });
    expect((await api.searchProducts("2002")).map((p) => p.id)).toEqual([itemB]);
    expect((await api.searchProducts("item")).map((p) => p.name)).toEqual(["Item A", "Item B"]);
    expect((await api.searchProducts("")).length).toBe(2);
  });

  it("lookupCode in core is exact, not a prefix", () => {
    expect(lookupCode(db, "200")).toBeUndefined();
    expect(lookupCode(db, "2001")?.variantId).toBe(sizeS);
  });

  it("needs the sell permission", async () => {
    await api.logout();
    await expect(api.lookupCode("2001")).rejects.toThrow();
    await expect(api.searchItems("item")).rejects.toThrow();
  });
});
