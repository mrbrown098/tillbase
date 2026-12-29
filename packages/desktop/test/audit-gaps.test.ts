import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase } from "@tillbase/core";
import { createHandlers } from "../electron/handlers";
import type { TillbaseApi } from "../shared/api";

let api: TillbaseApi;
beforeEach(async () => {
  api = createHandlers(openDatabase(":memory:"), "T1", () => Date.parse("2026-12-01T08:00:00Z"));
  await api.setupOwner("Boss", "1111");
  await api.openShift(10_000);
});
const actions = async () => (await api.listAudit({})).map((e) => e.action);
const lastOf = async (action: string) => (await api.listAudit({})).find((e) => e.action === action)!;

describe("customer changes are audited, without private contact details", () => {
  it("create, update, points, wallet, top-up, credit limit, repayment, write-off", async () => {
    const c = await api.createCustomer({ name: "Customer A", phone: "0300 1112223", address: "Street 1" });
    await api.updateCustomer(c.id, { name: "Customer B", phone: "0300 9998887" });
    await api.adjustCustomerPoints(c.id, 5, "goodwill");
    await api.adjustCustomerWallet(c.id, 1000, "correction");
    await api.topUpWallet(c.id, 2000, "cash", "memo");
    await api.setCreditLimit(c.id, 50_000);
    const a = await actions();
    for (const x of ["customer.create", "customer.update", "customer.points_adjust", "customer.wallet_adjust", "customer.wallet_topup", "khata.credit_limit"]) expect(a).toContain(x);
    const all = JSON.stringify(await api.listAudit({}));
    expect(all).not.toContain("1112223");
    expect(all).not.toContain("9998887");
    expect(all).not.toContain("Street 1");
    expect((await lastOf("customer.update")).summary).toContain("name, phone");
  });
  it("khata repayment and write-off", async () => {
    const item = await api.createProduct({ name: "Item A", priceMinor: 10_000, trackStock: false });
    const c = await api.createCustomer({ name: "Customer A", phone: "0300 1" });
    await api.checkout({ lines: [{ productId: item.id, qty: 1 }], payments: [], customerId: c.id, onAccountMinor: 10_000 });
    await api.repayCustomer(c.id, 3_000, "cash");
    await api.writeOffCustomer(c.id, "bad debt", 2_000);
    const e = await lastOf("khata.writeoff");
    expect(e.detail).toMatchObject({ amountMinor: 2_000, reason: "bad debt" });
    expect(await actions()).toContain("khata.repay");
  });
  it("a failed change leaves no audit line", async () => {
    const c = await api.createCustomer({ name: "Customer A" });
    await expect(api.adjustCustomerWallet(c.id, -999_999, "x")).rejects.toThrow();
    expect(await actions()).not.toContain("customer.wallet_adjust");
  });
});

describe("purchases and expenses are audited", () => {
  it("expense add/void and category", async () => {
    const cat = await api.addExpenseCategory("Category A");
    const e = await api.addExpense({ categoryId: cat.id, description: "Item A bill", amountMinor: 4_000 }, true);
    await api.voidExpense(e.id, "entered twice");
    const a = await actions();
    expect(a).toEqual(expect.arrayContaining(["expense.category_add", "expense.add", "expense.void"]));
    expect((await lastOf("expense.add")).detail).toMatchObject({ amountMinor: 4_000, fromDrawer: true });
  });
  it("purchase record/pay and purchase orders", async () => {
    const p = await api.createProduct({ name: "Item A", priceMinor: 500, trackStock: true });
    const pur = await api.recordPurchase({ supplier: "Supplier A", items: [{ productId: p.id, qty: 10, costMinor: 3_000 }], paidMinor: 1_000 });
    await api.payPurchase(pur.id, 500, "cash");
    const o = await api.createPurchaseOrder({ supplier: "Supplier A", lines: [{ productId: p.id, qty: 5, unitCostMinor: 300 }] });
    await api.cancelPurchaseOrder(o.id, "changed mind");
    const a = await actions();
    expect(a).toEqual(expect.arrayContaining(["purchase.record", "purchase.pay", "purchase_order.create", "purchase_order.cancel"]));
  });
});
