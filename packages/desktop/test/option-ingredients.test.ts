import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase } from "@tillbase/core";
import { createHandlers } from "../electron/handlers";
import type { TillbaseApi } from "../shared/api";

let api: TillbaseApi;

beforeEach(async () => {
  api = createHandlers(openDatabase(":memory:"), "T1", () => 1_000_000);
  await api.setupOwner("Boss", "1111");
  await api.openShift(10_000);
});

const stock = async (id: string) => (await api.listItems("ingredient")).find((p) => p.id === id)!.stock;

describe("option values that use ingredients, through the API", () => {
  it("uses the stock at checkout, gives it back on refund, and audits the link", async () => {
    const ing = await api.createProduct({ name: "Ingredient A", kind: "ingredient", unit: "kg", priceMinor: 0, trackStock: true }, 10);
    const dish = await api.createProduct({ name: "Item A", priceMinor: 1_000, taxRateBp: 0, trackStock: false });
    const g = await api.saveOptionGroup({ name: "Extras", mode: "multiple", values: [{ name: "Extra A", priceDeltaMinor: 100, ingredient: { productId: ing.id, qty: 0.5 } }] });
    await api.setItemOptionGroups(dish.id, [g.id]);
    const options = [{ groupId: g.id, valueId: g.values[0]!.id }];
    const q = await api.quoteItem({ productId: dish.id, variantId: null, qty: 4, selections: options });
    const { sale } = await api.checkout({ lines: [{ productId: dish.id, qty: 4, options, unitPriceMinor: q.unitPriceMinor }], payments: [{ method: "cash", amountMinor: q.totalMinor }] });
    expect(await stock(ing.id)).toBe(8);
    expect(sale.items[0]!.options[0]!.stock).toMatchObject({ mode: "add", name: "Ingredient A", qty: 0.5 });
    await api.refundSale({ saleId: sale.id, lines: [{ saleItemId: sale.items[0]!.id, qty: 2 }], reason: "r", restock: true, method: "cash" });
    expect(await stock(ing.id)).toBe(9);
    const log = await api.listAudit({ limit: 50 });
    const entry = log.find((e) => e.action === "catalog.option_group")!;
    expect(JSON.stringify(entry.detail)).toContain(ing.id);
    await expect(api.checkout({ lines: [{ productId: dish.id, qty: 40, options }], payments: [{ method: "cash", amountMinor: 1_000_000 }] })).rejects.toThrow(/Not enough stock for Ingredient A/);
    expect(await stock(ing.id)).toBe(9);
  });
});
