import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase } from "@tillbase/core";
import { createHandlers } from "../electron/handlers";
import type { TillbaseApi } from "../shared/api";

let api: TillbaseApi;
let itemA: string;
let itemB: string;
let ingA: string;

beforeEach(async () => {
  api = createHandlers(openDatabase(":memory:"), "T1", () => 1_000_000);
  await api.setupOwner("Boss", "1111");
  itemA = (await api.createProduct({ name: "Item A", priceMinor: 500, trackStock: false })).id;
  itemB = (await api.createProduct({ name: "Item B", priceMinor: 700, trackStock: false })).id;
  ingA = (await api.createProduct({ name: "Ingredient A", kind: "ingredient", unit: "kg", priceMinor: 0 })).id;
});

const names = async (...a: Parameters<TillbaseApi["listItems"]>) => (await api.listItems(...a)).map((i) => i.name);

describe("listItems and archived items", () => {
  it("leaves archived items out by default, exactly as before", async () => {
    await api.archiveItem(itemA);
    expect(await names()).toEqual(["Item B", "Ingredient A"]);
    expect(await names("all", {})).toEqual(["Item B", "Ingredient A"]);
    expect(await names("all", { includeArchived: false })).toEqual(["Item B", "Ingredient A"]);
    expect(await names("product")).toEqual(["Item B"]);
  });
  it("includes them, marked active:false, when asked; kind filters still apply", async () => {
    await api.archiveItem(itemA);
    await api.updateProduct(ingA, { active: false }); // ingredients are archived through the product record
    const all = await api.listItems("all", { includeArchived: true });
    expect(all.map((i) => [i.name, i.active])).toEqual([["Item A", false], ["Item B", true], ["Ingredient A", false]]);
    expect((await names("product", { includeArchived: true }))).toEqual(["Item A", "Item B"]);
    expect((await names("ingredient", { includeArchived: true }))).toEqual(["Ingredient A"]);
    expect((await api.listItems("ingredient", { includeArchived: true }))[0]!.stock).toBe(0);
  });
  it("lets the catalogue screen restore an archived item it found that way, and audits it", async () => {
    await api.archiveItem(itemA);
    const archived = (await api.listItems("all", { includeArchived: true })).filter((i) => !i.active);
    expect(archived.map((i) => i.id)).toEqual([itemA]);
    await api.restoreItem(archived[0]!.id);
    expect(await names()).toEqual(["Item A", "Item B", "Ingredient A"]);
    const notes = (await api.listAudit({})).filter((e) => e.action === "catalog.item").map((e) => e.summary);
    expect(notes).toEqual(expect.arrayContaining(["Archived Item A", "Restored Item A"]));
  });
  it("ingredients come back with updateProduct, since restoreItem is for menu items", async () => {
    await api.updateProduct(ingA, { active: false });
    await expect(api.restoreItem(ingA)).rejects.toThrow(/not found/);
    expect((await api.listItems("ingredient", { includeArchived: true }))[0]).toMatchObject({ name: "Ingredient A", active: false });
    await api.updateProduct(ingA, { active: true });
    expect(await names("ingredient")).toEqual(["Ingredient A"]);
  });
  it("is for managers and owners only, and restored items can be sold again", async () => {
    await api.archiveItem(itemB);
    await api.openShift(0);
    await expect(api.checkout({ lines: [{ productId: itemB, qty: 1 }], payments: [{ method: "cash", amountMinor: 700 }] })).rejects.toThrow();
    await api.restoreItem(itemB);
    expect((await api.checkout({ lines: [{ productId: itemB, qty: 1 }], payments: [{ method: "cash", amountMinor: 700 }] })).sale.totalMinor).toBe(700);
    await api.createStaff({ name: "Cash", pin: "2222", role: "cashier" });
    await api.logout();
    await api.login((await api.loginUsers()).find((u) => u.name === "Cash")!.id, "2222");
    await expect(api.listItems("all", { includeArchived: true })).rejects.toThrow();
  });
});
