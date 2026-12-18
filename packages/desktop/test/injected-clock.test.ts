import { describe, expect, it } from "vitest";
import { openDatabase } from "@tillbase/core";
import { createHandlers } from "../electron/handlers";

// Everything the app writes with a time (sales, shifts, refunds, stock, purchases, orders) uses the one clock it was given,
// the same clock that decides what is on sale. A frozen clock therefore gives a fully predictable day.
const T0 = new Date(2026, 4, 3, 9, 30, 0).getTime(); // 3 May 2026, 09:30 local

describe("the injected clock governs every timestamp", () => {
  it("stamps shifts, sales, refunds, stock, purchases and orders from it, and the day close finds them", async () => {
    let t = T0;
    const db = openDatabase(":memory:");
    const api = createHandlers(db, "T1", () => t);
    await api.setupOwner("Boss", "1111");
    const iso = () => new Date(t).toISOString();

    await api.openShift(5_000);
    expect(db.prepare("SELECT opened_at FROM shifts").pluck().get()).toBe(iso());
    const p = await api.createProduct({ name: "Item A", priceMinor: 500, taxRateBp: 0, trackStock: true });
    t += 60_000;
    await api.recordPurchase({ items: [{ productId: p.id, qty: 10, costMinor: 1_000 }] });
    t += 60_000;
    const sale = (await api.checkout({ lines: [{ productId: p.id, qty: 2 }], payments: [{ method: "cash", amountMinor: 1_000 }] })).sale;
    expect(sale.createdAt).toBe(iso());
    t += 60_000;
    await api.adjustStock(p.id, -1, "waste");
    t += 60_000;
    const refund = await api.refundSale({ saleId: sale.id, lines: [{ saleItemId: sale.items[0]!.id, qty: 1 }], method: "cash", reason: "test", restock: true });
    expect(refund.createdAt).toBe(iso());

    const stamps = (sql: string) => db.prepare(sql).pluck().all() as string[];
    expect(stamps("SELECT created_at FROM purchases")).toEqual([new Date(T0 + 60_000).toISOString()]);
    expect(stamps("SELECT created_at FROM stock_movements ORDER BY rowid")).toEqual([
      new Date(T0 + 60_000).toISOString(), new Date(T0 + 120_000).toISOString(), new Date(T0 + 180_000).toISOString(), new Date(T0 + 240_000).toISOString(),
    ]);
    expect(stamps("SELECT created_at FROM cash_movements ORDER BY rowid")).toEqual([iso()]); // the cash paid back on the refund

    // The day close for that frozen day sees the sale: there is no gap between "today" and the stamps.
    const report = await api.dayCloseReport("2026-05-03");
    expect(report).toMatchObject({ salesCount: 1, billedMinor: 1_000, refundedMinor: 500 });
  });
  it("lets a test book a sale on one day and another the next, without touching the real clock", async () => {
    let t = T0;
    const api = createHandlers(openDatabase(":memory:"), "T1", () => t);
    await api.setupOwner("Boss", "1111");
    await api.openShift(0);
    const p = await api.createProduct({ name: "Item A", priceMinor: 500, taxRateBp: 0, trackStock: false });
    const pay = [{ method: "cash" as const, amountMinor: 500 }];
    await api.checkout({ lines: [{ productId: p.id, qty: 1 }], payments: pay });
    t += 24 * 3_600_000;
    await api.checkout({ lines: [{ productId: p.id, qty: 1 }], payments: pay });
    expect((await api.dayCloseReport("2026-05-03")).salesCount).toBe(1);
    expect((await api.dayCloseReport("2026-05-04")).salesCount).toBe(1);
  });
});
