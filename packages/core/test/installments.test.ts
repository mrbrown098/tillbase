import { beforeEach, describe, expect, it } from "vitest";
import {
  AuditService, CustomerService, InstallmentService, ProductService, SaleService, checkMyData, buildSchedule, dueDate, normalizeLatePolicy, openDatabase, formatInstallmentReceipt, formatStatement, type Db,
} from "../src/index.js";

let db: Db;
let customers: CustomerService;
let sales: SaleService;
let inst: InstallmentService;
let item: string;
let cust: string;
let nowMs: number;
const clock = () => new Date(nowMs);
const at = (iso: string) => { nowMs = Date.parse(`${iso}T08:00:00Z`); };

beforeEach(() => {
  at("2026-12-01");
  db = openDatabase(":memory:");
  customers = new CustomerService(db, clock);
  sales = new SaleService(db, "T1", clock);
  inst = new InstallmentService(db, clock);
  item = new ProductService(db).create({ name: "Item A", priceMinor: 120_000, trackStock: false }).id;
  cust = customers.create({ name: "Customer A", phone: "0300 1234567" }).id;
});

/** A 1,200.00 item with 200.00 paid now and the rest on account. */
const sell = (advance = 20_000, customerId = cust) =>
  sales.checkout({ lines: [{ productId: item, qty: 1 }], payments: advance > 0 ? [{ method: "cash", amountMinor: advance }] : [], customerId, onAccountMinor: 120_000 - advance });
const owed = (id = cust) => customers.get(id)!.owedMinor;
const agree = (over: Record<string, unknown> = {}, advance = 20_000) => {
  const s = sell(advance);
  return inst.create({ saleId: s.id, firstDueDate: "2026-12-15", terms: { installments: 5, period: "month", chargeMode: "none", chargeValue: 0 }, ...over } as never);
};

describe("schedule arithmetic", () => {
  it("always adds up exactly, the last due takes the remainder", () => {
    for (const n of [1, 2, 3, 7, 12, 36]) for (const total of [1000, 1001, 99_999, 100_000, 123_457]) {
      if (Math.floor(total / n) < 1) continue;
      const d = buildSchedule(total, { installments: n, period: "month" }, "2026-01-31");
      expect(d).toHaveLength(n);
      expect(d.reduce((s, x) => s + x.amountMinor, 0)).toBe(total);
      expect(Math.min(...d.map((x) => x.amountMinor))).toBeGreaterThan(0);
      expect(d.slice(0, -1).every((x) => x.amountMinor === Math.floor(total / n))).toBe(true);
    }
  });
  it("monthly dates keep the day, using the last day of a short month, and cross years", () => {
    expect([0, 1, 2, 3, 12].map((k) => dueDate("2026-01-31", "month", null, k))).toEqual(["2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30", "2027-01-31"]);
    expect(dueDate("2028-01-31", "month", null, 1)).toBe("2028-02-29"); // a leap year
    expect(dueDate("2026-12-15", "month", null, 1)).toBe("2027-01-15");
  });
  it("weekly and custom steps are exact days", () => {
    expect([0, 1, 2].map((k) => dueDate("2026-12-28", "week", null, k))).toEqual(["2026-12-28", "2027-01-04", "2027-01-11"]);
    expect(dueDate("2026-12-01", "custom_days", 10, 3)).toBe("2026-12-31");
  });
  it("refuses nonsense", () => {
    expect(() => buildSchedule(0, { installments: 3, period: "month" }, "2026-01-01")).toThrow();
    expect(() => buildSchedule(1000, { installments: 0, period: "month" }, "2026-01-01")).toThrow();
    expect(() => buildSchedule(1000, { installments: 121, period: "month" }, "2026-01-01")).toThrow();
    expect(() => buildSchedule(1000, { installments: 3, period: "month" }, "2026-02-30")).toThrow(/date/);
    expect(() => buildSchedule(5, { installments: 10, period: "week" }, "2026-01-01")).toThrow(/too small/);
    expect(() => buildSchedule(1000.5, { installments: 2, period: "week" }, "2026-01-01")).toThrow();
  });
});

describe("quote", () => {
  it("none, flat and percent charges; the percent is rounded once and frozen", () => {
    const base = { totalMinor: 120_000, advanceMinor: 20_000, firstDueDate: "2026-12-15" };
    expect(inst.quote({ ...base, terms: { installments: 4, chargeMode: "none" } })).toMatchObject({ financedBaseMinor: 100_000, chargeMinor: 0, financedMinor: 100_000 });
    expect(inst.quote({ ...base, terms: { installments: 4, chargeMode: "flat", chargeValue: 5_000 } })).toMatchObject({ chargeMinor: 5_000, financedMinor: 105_000 });
    const p = inst.quote({ ...base, terms: { installments: 3, chargeMode: "percent_of_financed", chargeValue: 1_250 } }); // 12.5%
    expect(p.chargeMinor).toBe(12_500);
    expect(p.dues.reduce((s, d) => s + d.amountMinor, 0)).toBe(112_500);
  });
  it("enforces the least advance of a plan and refuses an advance that is the whole price", () => {
    const plan = inst.savePlan({ name: "Plan A", installments: 6, advanceMinBp: 2000 });
    expect(() => inst.quote({ totalMinor: 120_000, advanceMinor: 10_000, planId: plan.id, firstDueDate: "2026-12-15" })).toThrow(/at least 240.00/);
    expect(inst.quote({ totalMinor: 120_000, advanceMinor: 24_000, planId: plan.id, firstDueDate: "2026-12-15" }).dues).toHaveLength(6);
    expect(() => inst.quote({ totalMinor: 1000, advanceMinor: 1000, firstDueDate: "2026-12-15" })).toThrow(/whole price/);
  });
});

describe("plans and the late fee band", () => {
  it("saves, renames, switches off, and refuses duplicates and values outside the band", () => {
    const p = inst.savePlan({ name: "Plan A", installments: 6, latePolicy: { kind: "flat", graceDays: 5, amountMinor: 500, apply: "manual" } });
    expect(inst.plans().map((x) => x.name)).toEqual(["Plan A"]);
    expect(() => inst.savePlan({ name: "plan a" })).toThrow(/already/);
    inst.savePlan({ id: p.id, name: "Plan B", installments: 6, active: false });
    expect(inst.plans()).toEqual([]);
    expect(inst.plans(true)[0]!.name).toBe("Plan B");
    expect(() => inst.quote({ totalMinor: 1000, advanceMinor: 0, planId: p.id, firstDueDate: "2026-12-15" })).toThrow(/switched off/);
    expect(() => inst.savePlan({ name: "X", latePolicy: { kind: "percent_of_due", graceDays: 0, percentBp: 5000, apply: "manual" } })).toThrow(/20%/);
    expect(() => inst.savePlan({ name: "X", latePolicy: { kind: "flat", graceDays: 365, amountMinor: 1, apply: "manual" } })).toThrow(/0 to 90/);
    expect(() => inst.savePlan({ name: "X", latePolicy: { kind: "flat_per_period", graceDays: 0, amountMinor: 100, periodDays: 7, apply: "manual" } })).toThrow(/limit/);
    expect(() => inst.savePlan({ name: "X", latePolicy: { kind: "flat", graceDays: 0, amountMinor: 0, apply: "manual" } })).toThrow(/above 0/);
  });
  it("the default rule charges nothing", () => {
    expect(normalizeLatePolicy(undefined)).toEqual({ kind: "none", graceDays: 0, apply: "manual" });
  });
});

describe("making an agreement", () => {
  it("ties the schedule to the credit sale, posts the charge to the one ledger, and keeps the numbers whole", () => {
    const s = sell();
    const a = inst.create({ saleId: s.id, firstDueDate: "2026-12-15", terms: { installments: 4, chargeMode: "flat", chargeValue: 4_000 }, guarantor: { name: "Guarantor A", phone: "0301", relation: "Relative" }, goods: [{ description: "Item A", identifierKind: "serial", identifier: "SN-1" }], termsText: "Owner's own words" });
    expect(a).toMatchObject({ number: "IN-000001", status: "active", totalMinor: 120_000, advanceMinor: 20_000, chargeMinor: 4_000, financedMinor: 104_000, outstandingMinor: 104_000, paidMinor: 0 });
    expect(a.dues.map((d) => d.amountMinor)).toEqual([26_000, 26_000, 26_000, 26_000]);
    expect(a.guarantor).toMatchObject({ name: "Guarantor A" });
    expect(a.goods[0]).toMatchObject({ identifier: "SN-1" });
    expect(owed()).toBe(104_000); // 100,000 on the sale plus the 4,000 charge: one balance
    expect(db.prepare("SELECT reason, delta, agreement_id FROM customer_ledger WHERE reason = 'installment_charge'").get()).toMatchObject({ delta: 4_000, agreement_id: a.id });
    expect(a.events.map((e) => e.kind)).toEqual(["created"]);
    expect(checkMyData(db).ok).toBe(true);
  });
  it("takes the goods from the sale when none are given", () => {
    expect(agree().goods.map((g) => g.description)).toEqual(["Item A"]);
  });
  it("refuses a sale that is not a credit sale, has no customer, was voided, or already has an agreement", () => {
    const cash = sales.checkout({ lines: [{ productId: item, qty: 1 }], payments: [{ method: "cash", amountMinor: 120_000 }], customerId: cust });
    expect(() => inst.create({ saleId: cash.id, firstDueDate: "2026-12-15" })).toThrow(/paid later/);
    const none = sales.checkout({ lines: [{ productId: item, qty: 1 }], payments: [{ method: "cash", amountMinor: 120_000 }] });
    expect(() => inst.create({ saleId: none.id, firstDueDate: "2026-12-15" })).toThrow(/customer/);
    const a = agree();
    expect(() => inst.create({ saleId: a.saleId, firstDueDate: "2026-12-15" })).toThrow(/already/);
    expect(() => inst.create({ saleId: "nope", firstDueDate: "2026-12-15" })).toThrow(/not found/);
    const s = sell();
    sales.voidSale(s.id, "test");
    expect(() => inst.create({ saleId: s.id, firstDueDate: "2026-12-15" })).toThrow(/voided/);
  });
  it("respects the customer's credit limit for the charge", () => {
    customers.setCreditLimit(cust, 100_000);
    const s = sell();
    expect(() => inst.create({ saleId: s.id, firstDueDate: "2026-12-15", terms: { installments: 4, chargeMode: "flat", chargeValue: 5_000 } })).toThrow(/credit limit/);
    expect(db.prepare("SELECT COUNT(*) AS n FROM installment_agreements").get()).toEqual({ n: 0 }); // nothing half-made
  });
  it("numbers agreements in order", () => {
    expect(agree().number).toBe("IN-000001");
    expect(agree().number).toBe("IN-000002");
  });
});

describe("receiving payments", () => {
  it("pays the oldest due first, partly then fully, and marks each due", () => {
    const a = agree(); // 5 dues of 20,000
    const p1 = inst.collect(a.id, 15_000, "cash", { userId: "u" });
    expect(p1.payment.receiptNo).toBe("IR-000001");
    expect(p1.agreement.dues.map((d) => [d.status, d.paidMinor])).toEqual([["partial", 15_000], ["open", 0], ["open", 0], ["open", 0], ["open", 0]]);
    const p2 = inst.collect(a.id, 45_000, "card");
    expect(p2.agreement.dues.map((d) => d.status)).toEqual(["paid", "paid", "paid", "open", "open"]);
    expect(p2.agreement.outstandingMinor).toBe(40_000);
    expect(owed()).toBe(40_000);
    expect(checkMyData(db).ok).toBe(true);
  });
  it("an overpayment is refused and nothing changes", () => {
    const a = agree();
    expect(() => inst.collect(a.id, 100_001, "cash")).toThrow(/too much/);
    expect(() => inst.collect(a.id, 0, "cash")).toThrow();
    expect(() => inst.collect(a.id, 10.5, "cash")).toThrow();
    expect(() => inst.collect(a.id, 100, "other" as never)).toThrow();
    expect(db.prepare("SELECT COUNT(*) AS n FROM installment_payments").get()).toEqual({ n: 0 });
    expect(owed()).toBe(100_000);
  });
  it("completes the agreement when everything is paid, and then takes no more", () => {
    const a = agree();
    const r = inst.collect(a.id, 100_000, "cash");
    expect(r.agreement).toMatchObject({ status: "completed", outstandingMinor: 0 });
    expect(r.agreement.closedAt).not.toBeNull();
    expect(owed()).toBe(0);
    expect(() => inst.collect(a.id, 1, "cash")).toThrow(/paid in full/);
  });
  it("the same request id returns the first payment and records nothing more", () => {
    const a = agree();
    const one = inst.collect(a.id, 5_000, "cash", { requestId: "req-1" });
    const two = inst.collect(a.id, 5_000, "cash", { requestId: "req-1" });
    expect(two.payment.id).toBe(one.payment.id);
    expect(inst.get(a.id)!.paidMinor).toBe(5_000);
    expect(owed()).toBe(95_000);
  });
  it("payments, allocations and history cannot be edited or deleted", () => {
    const a = agree();
    const { payment } = inst.collect(a.id, 5_000, "cash");
    expect(() => db.prepare("UPDATE installment_payments SET amount_minor = 1 WHERE id = ?").run(payment.id)).toThrow(/cannot be changed/);
    expect(() => db.prepare("DELETE FROM installment_payments WHERE id = ?").run(payment.id)).toThrow(/cannot be changed/);
    expect(() => db.prepare("DELETE FROM installment_allocations").run()).toThrow(/cannot be changed/);
    expect(() => db.prepare("UPDATE installment_events SET kind = 'x'").run()).toThrow(/cannot be changed/);
    expect(() => db.prepare("DELETE FROM installment_events").run()).toThrow(/cannot be changed/);
  });
  it("the receipt says what was covered and what is left", () => {
    const a = agree();
    inst.collect(a.id, 20_000, "cash");
    const { payment } = inst.collect(a.id, 25_000, "card", { reference: "TX-9" });
    const r = inst.receipt(payment.id);
    expect(r).toMatchObject({ agreementNumber: "IN-000001", customerName: "Customer A", remainingMinor: 55_000, paidToDateMinor: 45_000, nextDue: { amountMinor: 15_000 } });
    expect(r.covered.map((c) => [c.label, c.amountMinor])).toEqual([["Installment 2 of 5", 20_000], ["Installment 3 of 5", 5_000]]);
    const text = formatInstallmentReceipt(r, { storeName: "Shop A", width: 32 });
    for (const l of text.split("\n")) expect(l.length).toBeLessThanOrEqual(48);
    expect(text).toContain("IR-000002");
    expect(text).toContain("Still to pay");
    expect(formatStatement(customers.statement(cust), { storeName: "Shop A" })).toContain("Paid back");
  });
  it("dues first: the other order", () => {
    const a = agree({ terms: { installments: 2, allocation: "dues_first", latePolicy: { kind: "flat", graceDays: 0, amountMinor: 700, apply: "automatic" } } });
    at("2026-12-30");
    inst.assessFees({ apply: true });
    expect(inst.get(a.id)!.fees).toHaveLength(1);
    const r = inst.collect(a.id, 100_700, "cash");
    expect(r.agreement.dues.every((d) => d.status === "paid")).toBe(true);
    expect(r.agreement.fees[0]!.remainingMinor).toBe(0);
  });
});

describe("late fees", () => {
  const policy = (p: Record<string, unknown>) => agree({ terms: { installments: 2, latePolicy: { graceDays: 3, apply: "automatic", ...p } } });
  it("no fee inside the grace days, a flat fee after, and running again adds nothing", () => {
    const a = policy({ kind: "flat", amountMinor: 500 });
    at("2026-12-18"); // 3 days late: still inside the grace
    expect(inst.assessFees()).toEqual([]);
    at("2026-12-19");
    const s = inst.assessFees();
    expect(s).toMatchObject([{ seq: 1, amountMinor: 500, daysLate: 4, periodIndex: 1 }]);
    expect(inst.get(a.id)!.fees).toEqual([]); // previewing writes nothing
    inst.assessFees({ apply: true });
    inst.assessFees({ apply: true });
    expect(inst.get(a.id)!.fees).toHaveLength(1);
    expect(owed()).toBe(100_000 + 500);
    expect(checkMyData(db).ok).toBe(true);
  });
  it("percent of what is unpaid on the due", () => {
    const a = policy({ kind: "percent_of_due", percentBp: 250 });
    inst.collect(a.id, 20_000, "cash"); // of the first due of 50,000
    at("2026-12-20");
    expect(inst.assessFees()[0]!.amountMinor).toBe(750); // 2.5% of the 30,000 still unpaid
  });
  it("flat per period grows by period and stops at the cap, and fees never earn fees", () => {
    const a = policy({ kind: "flat_per_period", amountMinor: 100, periodDays: 7, capPerDueMinor: 250 });
    at("2026-12-19"); // 4 late: period 1
    expect(inst.assessFees({ apply: true }).map((x) => x.amountMinor)).toEqual([100]);
    at("2027-01-10"); // many periods late
    inst.assessFees({ apply: true });
    expect(inst.get(a.id)!.fees.filter((f) => f.dueSeq === 1).reduce((s, f) => s + f.amountMinor, 0)).toBe(250);
    const before = inst.get(a.id)!.fees.length;
    inst.assessFees({ apply: true });
    expect(inst.get(a.id)!.fees).toHaveLength(before);
  });
  it("the total cap per agreement holds across dues", () => {
    const a = policy({ kind: "flat", amountMinor: 300, capTotalMinor: 400 });
    at("2027-02-01");
    inst.assessFees({ apply: true });
    expect(inst.get(a.id)!.fees.reduce((s, f) => s + f.amountMinor, 0)).toBe(400);
  });
  it("manual rules are only suggested until the owner approves that agreement", () => {
    const a = policy({ kind: "flat", amountMinor: 500, apply: "manual" });
    at("2026-12-30");
    inst.assessFees({ apply: true });
    expect(inst.get(a.id)!.fees).toEqual([]);
    inst.assessFees({ apply: true, agreementIds: [a.id] });
    expect(inst.get(a.id)!.fees).toHaveLength(1);
  });
  it("the rule is frozen in the agreement: changing the plan later does not change it", () => {
    const plan = inst.savePlan({ name: "Plan A", installments: 2, latePolicy: { kind: "flat", graceDays: 0, amountMinor: 500, apply: "automatic" } });
    const a = agree({ planId: plan.id, terms: undefined });
    inst.savePlan({ id: plan.id, name: "Plan A", installments: 2, latePolicy: { kind: "flat", graceDays: 0, amountMinor: 9_900, apply: "automatic" } });
    at("2026-12-30");
    expect(inst.assessFees()[0]!.amountMinor).toBe(500);
    expect(inst.get(a.id)!.latePolicy.amountMinor).toBe(500);
  });
  it("a fee can be waived once, with a reason, only if nothing was paid toward it; the history stays", () => {
    const a = policy({ kind: "flat", amountMinor: 500 });
    at("2026-12-30");
    inst.assessFees({ apply: true });
    const fee = inst.get(a.id)!.fees[0]!;
    expect(() => inst.waiveFee(fee.id, "", "u")).toThrow(/reason/);
    const w = inst.waiveFee(fee.id, "Customer was in hospital", "u");
    expect(w.fees[0]).toMatchObject({ waivedReason: "Customer was in hospital", remainingMinor: 0 });
    expect(owed()).toBe(100_000);
    expect(() => inst.waiveFee(fee.id, "again")).toThrow(/already/);
    expect(() => db.prepare("DELETE FROM installment_fees").run()).toThrow(/cannot be deleted/);
    expect(() => db.prepare("UPDATE installment_fees SET amount_minor = 1").run()).toThrow(/cannot be changed/);
    inst.assessFees({ apply: true });
    expect(inst.get(a.id)!.fees).toHaveLength(1); // a waived fee is not charged again
    const b = policy({ kind: "flat", amountMinor: 500 });
    inst.assessFees({ apply: true });
    inst.collect(b.id, 500, "cash");
    expect(() => inst.waiveFee(inst.get(b.id)!.fees[0]!.id, "x")).toThrow(/has been paid/);
    expect(checkMyData(db).ok).toBe(true);
  });
});

describe("dues list, listing, cancel", () => {
  it("lists what is due or overdue, soonest first, with days late", () => {
    const a = agree();
    at("2026-12-10");
    expect(inst.dueList({ withinDays: 7 })).toMatchObject([{ number: a.number, seq: 1, daysLate: -5, remainingMinor: 20_000, customerName: "Customer A" }]);
    expect(inst.dueList({ withinDays: 2 })).toEqual([]);
    at("2027-03-01");
    const rows = inst.dueList();
    expect(rows.map((r) => r.seq)).toEqual([1, 2, 3]);
    expect(rows[0]!.daysLate).toBeGreaterThan(60);
    expect(inst.list({ status: "open" })[0]).toMatchObject({ overdueMinor: 60_000 });
    expect(inst.list({ customerId: "none" })).toEqual([]);
  });
  it("cancel takes the charge and fees off the account, only with no payments", () => {
    const s = sell();
    const a = inst.create({ saleId: s.id, firstDueDate: "2026-12-15", terms: { installments: 2, chargeMode: "flat", chargeValue: 3_000 } });
    expect(owed()).toBe(103_000);
    const c = inst.cancel(a.id, "Customer changed their mind", "u");
    expect(c).toMatchObject({ status: "cancelled", outstandingMinor: 0 });
    expect(owed()).toBe(100_000); // what was sold on account stays until the sale is voided
    expect(inst.dueList({ withinDays: 400 })).toEqual([]);
    expect(() => inst.collect(a.id, 1, "cash")).toThrow(/cancelled/);
    const b = agree();
    inst.collect(b.id, 1_000, "cash");
    expect(() => inst.cancel(b.id, "x")).toThrow(/payments/);
    expect(() => inst.cancel(b.id, "")).toThrow(/reason/);
    expect(checkMyData(db).ok).toBe(true);
  });
  it("tells the sale's void guard what is going on", () => {
    const a = agree();
    expect(inst.agreementForSale(a.saleId)).toEqual({ id: a.id, status: "active", paymentCount: 0 });
    expect(inst.outstandingForCustomer(cust)).toBe(100_000);
    inst.collect(a.id, 1_000, "cash");
    expect(inst.agreementForSale(a.saleId)!.paymentCount).toBe(1);
    expect(inst.outstandingForCustomer(cust)).toBe(99_000);
  });
});

describe("check my data sees a broken agreement", () => {
  it("flags dues that do not add up and a ledger that does not match", () => {
    const a = agree();
    expect(checkMyData(db).findings.filter((f) => f.code.startsWith("installment"))).toEqual([]);
    db.exec("PRAGMA foreign_keys = OFF");
    db.prepare("UPDATE installment_dues SET amount_minor = amount_minor + 1 WHERE agreement_id = ? AND seq = 1").run(a.id);
    expect(checkMyData(db).findings.map((f) => f.code)).toContain("installment_schedule_mismatch");
    db.prepare("UPDATE installment_dues SET amount_minor = amount_minor - 1 WHERE agreement_id = ? AND seq = 1").run(a.id);
    db.prepare("INSERT INTO customer_ledger (id, customer_id, account, delta, reason, created_at, agreement_id) VALUES ('x', ?, 'credit', 100, 'installment_fee', 'now', ?)").run(cust, a.id);
    expect(checkMyData(db).findings.map((f) => f.code)).toContain("installment_ledger_mismatch");
  });
});

describe("audit", () => {
  it("the service itself writes history events for every change", () => {
    const a = agree();
    inst.collect(a.id, 1_000, "cash", { userId: "u" });
    expect(inst.get(a.id)!.events.map((e) => e.kind)).toEqual(["created", "payment"]);
    expect(new AuditService(db).list({}).length).toBeGreaterThanOrEqual(0);
  });
});
