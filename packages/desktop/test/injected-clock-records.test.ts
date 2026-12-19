import { describe, expect, it } from "vitest";
import { openDatabase } from "@tillbase/core";
import { createHandlers } from "../electron/handlers";

// The records that used to keep the real time (audit log, customer ledger, expenses, labour, item and user timestamps, the day close's
// "generated at") now follow the one clock the app is given, like sales and stock already do.
const T0 = new Date(2026, 4, 3, 9, 30, 0).getTime(); // 3 May 2026, 09:30 local
const REAL_YEAR = String(new Date().getFullYear());

describe("the injected clock also governs the audit log, customers, expenses, labour, items and users", () => {
  it("stamps all of them from it, and 'today' for an expense or an advance is the clock's today", async () => {
    let t = T0;
    const db = openDatabase(":memory:");
    const api = createHandlers(db, "T1", () => t);
    const iso = () => new Date(t).toISOString();
    await api.setupOwner("Boss", "1111");
    await api.openShift(0);
    expect(db.prepare("SELECT created_at FROM users").pluck().get()).toBe(iso());

    t += 60_000;
    const item = await api.createProduct({ name: "Item A", priceMinor: 500, taxRateBp: 0, trackStock: false });
    expect(db.prepare("SELECT created_at, updated_at FROM products WHERE id = ?").get(item.id)).toEqual({ created_at: iso(), updated_at: iso() });
    t += 60_000;
    await api.updateProduct(item.id, { priceMinor: 600 });
    expect(db.prepare("SELECT created_at, updated_at FROM products WHERE id = ?").get(item.id)).toEqual({ created_at: new Date(T0 + 60_000).toISOString(), updated_at: iso() });

    t += 60_000;
    const cust = await api.createCustomer({ name: "Customer A" });
    expect(db.prepare("SELECT created_at FROM customers WHERE id = ?").pluck().get(cust.id)).toBe(iso());
    t += 60_000;
    await api.topUpWallet(cust.id, 1_000, "cash");
    expect(db.prepare("SELECT created_at FROM customer_ledger").pluck().all()).toEqual([iso()]);

    t += 60_000;
    const cat = await api.addExpenseCategory("Category A");
    const exp = await api.addExpense({ categoryId: cat.id, description: "Expense A", amountMinor: 700 });
    expect(db.prepare("SELECT created_at, spent_on FROM expenses WHERE id = ?").get(exp.id)).toEqual({ created_at: iso(), spent_on: "2026-05-03" });
    t += 60_000;
    await api.voidExpense(exp.id, "entered twice");
    expect(db.prepare("SELECT voided_at FROM expenses WHERE id = ?").pluck().get(exp.id)).toBe(iso());

    t += 60_000;
    const emp = await api.createEmployee({ name: "Worker A", payType: "hourly", payRateMinor: 1_000 });
    expect(db.prepare("SELECT created_at FROM employees WHERE id = ?").pluck().get(emp.id)).toBe(iso());
    t += 60_000;
    await api.clockIn(emp.id);
    expect(db.prepare("SELECT clock_in FROM attendance").pluck().get()).toBe(iso());
    t += 2 * 3_600_000;
    await api.clockOut(emp.id);
    expect(db.prepare("SELECT clock_out FROM attendance").pluck().get()).toBe(iso());
    await api.giveAdvance(emp.id, 500, "Advance A");
    expect(db.prepare("SELECT given_on, created_at FROM advances").get()).toEqual({ given_on: "2026-05-03", created_at: iso() });
    const slips = await api.runPayroll("2026-05-01", "2026-05-07");
    expect(db.prepare("SELECT created_at FROM payroll_runs").pluck().get()).toBe(iso());
    t += 60_000;
    await api.payPayslip(slips[0]!.id, "cash");
    expect(db.prepare("SELECT paid_at FROM payslips").pluck().get()).toBe(iso());

    t += 60_000;
    expect((await api.dayCloseReport("2026-05-03")).generatedAt).toBe(iso());

    await api.setOwnerView(true); // an audited change, a minute after setup
    // Every audit entry carries a time from the clock, in order: none from the real calendar.
    const at = db.prepare("SELECT at FROM audit_log ORDER BY rowid").pluck().all() as string[];
    expect(at.length).toBeGreaterThanOrEqual(2);
    expect(at[at.length - 1]).toBe(iso());
    expect(at.every((x) => x.startsWith("2026-05-03"))).toBe(true);
    expect([...at].sort()).toEqual(at);
    // ...and nothing anywhere was stamped with the real year.
    if (REAL_YEAR !== "2026") {
      for (const [table, col] of [["audit_log", "at"], ["customer_ledger", "created_at"], ["expenses", "created_at"], ["advances", "created_at"], ["products", "created_at"], ["users", "created_at"]]) {
        expect((db.prepare(`SELECT COUNT(*) FROM ${table} WHERE ${col} LIKE ?`).pluck().get(`${REAL_YEAR}%`) as number)).toBe(0);
      }
    }
  });
  it("the owner phone view's audit lines use its clock too", async () => {
    let t = T0;
    const db = openDatabase(":memory:");
    const api = createHandlers(db, "T1", () => t);
    await api.setupOwner("Boss", "1111");
    await api.setOwnerView(true);
    const { OwnerViewGateway } = await import("@tillbase/core");
    const g = new OwnerViewGateway(db, () => t);
    t += 5 * 60_000;
    const { code } = await api.createOwnerPairing();
    g.handle({ op: "pair", code, deviceName: "Phone A" }, "p");
    expect(db.prepare("SELECT at FROM audit_log WHERE action = 'ownerview.pair'").pluck().get()).toBe(new Date(t).toISOString());
  });
});
