import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, type Db } from "@tillbase/core";
import { createHandlers } from "../electron/handlers";
import type { TillbaseApi } from "../shared/api";

let api: TillbaseApi;
let db: Db;

beforeEach(async () => {
  db = openDatabase(":memory:");
  api = createHandlers(db, "T1", () => 1_000_000);
  await api.setupOwner("Boss", "1111");
  await api.openShift(10_000);
});

async function sized() {
  const a = await api.createProduct({ name: "Item A", priceMinor: 500, taxRateBp: 0, trackStock: true });
  const s = await api.saveVariant({ productId: a.id, axes: [{ axis: "Size", value: "S" }], priceMinor: 400 });
  const l = await api.saveVariant({ productId: a.id, axes: [{ axis: "Size", value: "L" }], priceMinor: 600 });
  await api.adjustStock(a.id, 10, "opening");
  return { a, s, l };
}

describe("stock per version over the API", () => {
  it("turns on with audit, sells per version, adjusts per version, and shows in posCatalog and lookup", async () => {
    const { a, s, l } = await sized();
    const v = await api.enableVariantStock(a.id, [{ variantId: s.id, qty: 4 }, { variantId: l.id, qty: 6 }]);
    expect(v).toMatchObject({ on: true, total: 10, unassigned: 0 });
    await api.adjustStock(a.id, -1, "waste", s.id);
    await expect(api.adjustStock(a.id, -1, "waste")).rejects.toThrow(/Choose which version/);
    await api.checkout({ lines: [{ productId: a.id, variantId: l.id, qty: 6 }], payments: [{ method: "cash", amountMinor: 3_600 }] });
    await expect(api.checkout({ lines: [{ productId: a.id, variantId: l.id, qty: 1 }], payments: [{ method: "cash", amountMinor: 600 }] })).rejects.toThrow(/Not enough stock for Item A \(L\)/);
    const view = await api.getVariantStock(a.id);
    expect(Object.fromEntries(view.variants.map((x) => [x.name, x.stock]))).toEqual({ S: 3, L: 0 });
    const row = (await api.posCatalog()).items.find((i) => i.id === a.id)!;
    expect(row.variantStock).toBe(true);
    expect(Object.fromEntries(row.variants.map((x) => [x.name, x.stock]))).toEqual({ S: 3, L: 0 });
    const audit = (await api.listAudit({})).map((e) => `${e.action}: ${e.summary}`);
    expect(audit.some((x) => /^stock\.variant: Item A now keeps stock per version/.test(x))).toBe(true);
    expect(audit.some((x) => /Stock of Item A \(S\) changed by -1: waste/.test(x))).toBe(true);
    await api.disableVariantStock(a.id);
    expect((await api.getVariantStock(a.id)).total).toBe(3);
  });
  it("needs the stock permission to change it, and the sell permission to read it", async () => {
    const { a, s } = await sized();
    await api.createStaff({ name: "Cy", pin: "2222", role: "cashier" });
    const cy = (await api.loginUsers()).find((u) => u.name === "Cy")!;
    await api.logout();
    await api.login(cy.id, "2222");
    await expect(api.getVariantStock(a.id)).resolves.toMatchObject({ on: false, total: 10 });
    await expect(api.enableVariantStock(a.id, [{ variantId: s.id, qty: 1 }])).rejects.toThrow(/permission/);
    await expect(api.disableVariantStock(a.id)).rejects.toThrow(/permission/);
    await expect(api.adjustStock(a.id, 1, "x")).rejects.toThrow(/permission/);
  });
});
