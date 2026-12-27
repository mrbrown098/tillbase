import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase } from "@tillbase/core";
import { createHandlers } from "../electron/handlers";
import { channels, type TillbaseApi } from "../shared/api";

let api: TillbaseApi;
let nowMs = Date.parse("2026-12-01T08:00:00Z");

async function signInAs(name: string, role: "owner" | "manager" | "cashier") {
  await api.logout();
  const owner = (await api.loginUsers()).find((u) => u.role === "owner")!;
  await api.login(owner.id, "1111");
  if (role === "owner") return;
  if (!(await api.loginUsers()).some((u) => u.name === name)) await api.createStaff({ name, pin: "2222", role });
  const u = (await api.loginUsers()).find((x) => x.name === name)!;
  await api.logout();
  await api.login(u.id, "2222");
}

beforeEach(async () => {
  nowMs = Date.parse("2026-12-01T08:00:00Z");
  api = createHandlers(openDatabase(":memory:"), "T1", () => nowMs);
  await api.setupOwner("Boss", "1111");
});

let n = 0;
async function creditSale(advance = 20_000) {
  const item = await api.createProduct({ name: "Item A", priceMinor: 120_000, trackStock: false });
  try { await api.openShift(10_000); } catch { /* already open */ }
  const c = await api.createCustomer({ name: n++ ? "Customer B" : "Customer A", phone: `0300 12345${n}0` });
  const r = await api.checkout({ lines: [{ productId: item.id, qty: 1 }], payments: [{ method: "cash", amountMinor: advance }], customerId: c.id, onAccountMinor: 120_000 - advance });
  return { c, sale: r.sale };
}
const terms = { installments: 4, period: "month" as const, chargeMode: "none" as const, chargeValue: 0 };

describe("wiring", () => {
  it("every installment method is a channel, a handler and ", () => {
    const names = ["listInstallmentPlans", "saveInstallmentPlan", "quoteInstallment", "createInstallment", "listInstallments", "getInstallment", "listInstallmentDues", "collectInstallment", "installmentReceiptText", "installmentReceipt", "printInstallmentReceipt", "assessInstallmentFees", "waiveInstallmentFee", "cancelInstallment"];
    for (const n of names) {
      expect(channels).toContain(n);
      expect(typeof (api as unknown as Record<string, unknown>)[n]).toBe("function");
    }
    for (const k of Object.keys(api)) expect(channels).toContain(k);
  });
});

describe("who may do what", () => {
  it("needs a sign-in", async () => {
    await api.logout();
    await expect(api.listInstallments()).rejects.toThrow(/sign in/);
  });
  it("cashier views and collects; manager creates and manages; only the owner saves plans", async () => {
    const { sale } = await creditSale();
    const no = /do not have permission/;
    await signInAs("Ali", "cashier");
    await expect(api.createInstallment({ saleId: sale.id, firstDueDate: "2026-12-15", terms })).rejects.toThrow(no);
    await expect(api.saveInstallmentPlan({ name: "Plan A" })).rejects.toThrow(no);
    await signInAs("Mo", "manager");
    await expect(api.saveInstallmentPlan({ name: "Plan A" })).rejects.toThrow(no);
    const a = await api.createInstallment({ saleId: sale.id, firstDueDate: "2026-12-15", terms });
    expect(a.number).toBe("IN-000001");
    await signInAs("Ali", "cashier");
    expect((await api.listInstallments()).length).toBe(1);
    const r = await api.collectInstallment(a.id, 10_000, "cash");
    expect(r.payment.receiptNo).toBe("IR-000001");
    await expect(api.waiveInstallmentFee("x", "y")).rejects.toThrow(no);
    await expect(api.cancelInstallment(a.id, "x")).rejects.toThrow(no);
    await signInAs("Boss", "owner");
    expect((await api.saveInstallmentPlan({ name: "Plan A", installments: 6 })).name).toBe("Plan A");
  });
});

describe("money and guards", () => {
  it("cash payments go into the drawer; card payments do not", async () => {
    const { sale } = await creditSale();
    const a = await api.createInstallment({ saleId: sale.id, firstDueDate: "2026-12-15", terms });
    const before = (await api.shiftSummary()).expectedCashMinor ?? 0;
    await api.collectInstallment(a.id, 5_000, "cash");
    expect((await api.shiftSummary()).expectedCashMinor).toBe(before + 5_000);
    await api.collectInstallment(a.id, 5_000, "card");
    expect((await api.shiftSummary()).expectedCashMinor).toBe(before + 5_000);
  });
  it("a repeated request id is harmless", async () => {
    const { sale } = await creditSale();
    const a = await api.createInstallment({ saleId: sale.id, firstDueDate: "2026-12-15", terms });
    const before = (await api.shiftSummary()).expectedCashMinor ?? 0;
    await api.collectInstallment(a.id, 5_000, "cash", { requestId: "r1" });
    await api.collectInstallment(a.id, 5_000, "cash", { requestId: "r1" });
    expect((await api.getInstallment(a.id)).paidMinor).toBe(5_000);
    expect((await api.shiftSummary()).expectedCashMinor).toBe(before + 5_000);
  });
  it("a sale on a live agreement cannot be refunded; voiding is only allowed before any payment", async () => {
    const { sale } = await creditSale();
    const a = await api.createInstallment({ saleId: sale.id, firstDueDate: "2026-12-15", terms });
    await api.collectInstallment(a.id, 5_000, "cash");
    await expect(api.voidSale(sale.id, "mistake")).rejects.toThrow();
    await expect(api.refundSale({ saleId: sale.id, lines: [], reason: "x" } as never)).rejects.toThrow();
    expect((await api.getInstallment(a.id)).status).toBe("active");
  });
  it("khata repayment and write-off cannot eat into the amount an agreement holds", async () => {
    const { c, sale } = await creditSale();
    await api.createInstallment({ saleId: sale.id, firstDueDate: "2026-12-15", terms });
    await expect(api.repayCustomer(c.id, 1_000, "cash")).rejects.toThrow();
    await expect(api.writeOffCustomer(c.id, "x")).rejects.toThrow();
    expect((await api.getCustomer(c.id)).owedMinor).toBe(100_000);
  });
});

describe("audit and receipt", () => {
  it("every change leaves an audit line, and the receipt text shows the numbers", async () => {
    const { sale } = await creditSale();
    const a = await api.createInstallment({ saleId: sale.id, firstDueDate: "2026-12-15", terms });
    const { payment } = await api.collectInstallment(a.id, 25_000, "cash");
    await api.cancelInstallment((await api.createInstallment({ saleId: (await creditSale()).sale.id, firstDueDate: "2026-12-15", terms })).id, "test");
    const text = await api.installmentReceiptText(payment.id, 32);
    expect(text).toContain("IR-000001");
    expect(text).toContain("IN-000001");
    const log = (await api.listAudit({})) as { action: string }[];
    const actions = log.map((l) => l.action);
    expect(actions).toContain("installment.create");
    expect(actions).toContain("installment.payment");
    expect(actions).toContain("installment.cancel");
  });
  it("lists dues as of a date", async () => {
    const { sale } = await creditSale();
    await api.createInstallment({ saleId: sale.id, firstDueDate: "2026-12-15", terms });
    expect(await api.listInstallmentDues({ asOf: "2026-12-10", withinDays: 2 })).toEqual([]);
    expect((await api.listInstallmentDues({ asOf: "2027-01-01" })).length).toBe(1);
  });
});
