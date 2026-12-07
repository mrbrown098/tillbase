import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, type Db } from "@tillbase/core";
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

async function deal() {
  const a = await api.createProduct({ name: "Item A", priceMinor: 800, taxRateBp: 1_000, trackStock: false });
  const b = await api.createProduct({ name: "Item B", priceMinor: 300, taxRateBp: 1_000, trackStock: false });
  const c = await api.createProduct({ name: "Item C", priceMinor: 350, taxRateBp: 1_000, trackStock: false });
  const d = await api.createProduct({ name: "Deal A", priceMinor: 1_000, taxRateBp: 1_000, trackStock: false });
  const saved = await api.saveBundle(d.id, { slots: [
    { name: "Main", choices: [{ productId: a.id, isDefault: true }] },
    { name: "Side", choices: [{ productId: b.id, isDefault: true }, { productId: c.id, upchargeMinor: 50 }] },
  ] });
  return { a, b, c, d, saved };
}

describe("bundles over the API", () => {
  it("is audited, appears in posCatalog, quotes and sells at the deal price", async () => {
    const { c, d, saved } = await deal();
    const audit = await api.listAudit({});
    expect(audit.some((e) => e.action === "catalog.bundle")).toBe(true);
    const item = (await api.posCatalog()).items.find((i) => i.id === d.id)!;
    expect(item.bundle!.slots.map((s) => s.name)).toEqual(["Main", "Side"]);
    expect(item.bundle!.slots[1]!.choices.every((x) => x.available)).toBe(true);
    const side = saved.slots[1]!;
    const pick = [{ slotId: side.id, choiceId: side.choices.find((x) => x.productId === c.id)!.id }];
    const q = await api.quoteItem({ productId: d.id, variantId: null, qty: 2, selections: [], components: pick });
    expect(q).toMatchObject({ unitPriceMinor: 1_050, totalMinor: 2_310 });
    expect(q.components.map((x) => x.name)).toEqual(["Item A", "Item C"]);
    const { sale, receipt } = await api.checkout({ lines: [{ productId: d.id, qty: 2, components: pick, unitPriceMinor: q.unitPriceMinor }], payments: [{ method: "cash", amountMinor: q.totalMinor }] });
    expect(sale.totalMinor).toBe(q.totalMinor);
    expect(sale.items[0]!.components.map((x) => x.name)).toEqual(["Item A", "Item C"]);
    expect(typeof receipt).toBe("string");
  });
  it("a bad pick has a stable code", async () => {
    const { d } = await deal();
    await expect(api.quoteItem({ productId: d.id, variantId: null, qty: 1, selections: [], components: [{ slotId: "x", choiceId: "y" }] })).rejects.toSatisfy((e: Error) => errorCodeOf(e.message) === "BUNDLE_SLOT_NOT_FOUND");
  });
  it("a deal can be put on an order and paid with its choices", async () => {
    const { d, c, saved } = await deal();
    const side = saved.slots[1]!;
    const o = await api.createOrder({ type: "takeaway" });
    const withItem = await api.addOrderItem(o.id, { productId: d.id, qty: 1, components: [{ slotId: side.id, choiceId: side.choices.find((x) => x.productId === c.id)!.id }] });
    expect(withItem.items[0]!.components.map((x) => x.name)).toEqual(["Item A", "Item C"]);
    expect(withItem.items[0]!.unitPriceMinor).toBe(1_050);
    const paid = await api.payOrder(o.id, [{ method: "cash", amountMinor: 1_155 }]);
    expect(paid.sale.items[0]!.components.map((x) => x.name)).toEqual(["Item A", "Item C"]);
  });
  it("cashiers may read a deal but not change or clear it", async () => {
    const { d } = await deal();
    await api.createStaff({ name: "Cy", pin: "2222", role: "cashier" });
    const cy = (await api.loginUsers()).find((u) => u.name === "Cy")!;
    await api.logout();
    await expect(api.getBundle(d.id)).rejects.toThrow();
    await api.login(cy.id, "2222");
    expect(await api.getBundle(d.id)).not.toBeNull();
    await expect(api.saveBundle(d.id, { slots: [{ name: "X", choices: [{ productId: d.id }] }] })).rejects.toThrow();
    await expect(api.clearBundle(d.id)).rejects.toThrow();
  });
});
