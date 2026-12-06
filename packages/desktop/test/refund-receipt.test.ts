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

async function refundedDeal() {
  const b = await api.createProduct({ name: "Item B", priceMinor: 300, taxRateBp: 0, trackStock: false });
  const d = await api.createProduct({ name: "Item D", priceMinor: 200, taxRateBp: 0, trackStock: false });
  const deal = await api.createProduct({ name: "Deal A", priceMinor: 1_000, taxRateBp: 0, trackStock: false });
  await api.saveBundle(deal.id, { slots: [{ name: "Main", choices: [{ productId: b.id, isDefault: true }] }, { name: "Drink", qty: 2, choices: [{ productId: d.id, isDefault: true }] }] });
  const { sale } = await api.checkout({ lines: [{ productId: deal.id, qty: 2 }], payments: [{ method: "cash", amountMinor: 2_000 }] });
  const refund = await api.refundSale({ saleId: sale.id, lines: [{ saleItemId: sale.items[0]!.id, qty: 1 }], reason: "Wrong order", restock: true, method: "cash" });
  return { sale, refund };
}

describe("refund slip over the API", () => {
  it("returns the text with the deal contents, and says there is no printer when none is set", async () => {
    const { refund } = await refundedDeal();
    const text = await api.refundReceiptText(refund.id);
    expect(text).toContain("REFUND");
    expect(text).toContain("  Main: Item B");
    expect(text).toContain("  Drink: Item D x2");
    expect(text).toContain("Reason: Wrong order");
    expect(await api.printRefundReceipt(refund.id)).toEqual({ status: "no_printer" });
    await expect(api.refundReceiptText("nope")).rejects.toThrow(/not found/);
  });
  it("needs the refund permission", async () => {
    const { refund } = await refundedDeal();
    await api.createStaff({ name: "Cy", pin: "2222", role: "cashier" });
    const cy = (await api.loginUsers()).find((u) => u.name === "Cy")!;
    await api.logout();
    await expect(api.refundReceiptText(refund.id)).rejects.toThrow();
    await api.login(cy.id, "2222");
    await expect(api.refundReceiptText(refund.id)).rejects.toThrow(/permission/);
    await expect(api.printRefundReceipt(refund.id)).rejects.toThrow(/permission/);
  });
});
