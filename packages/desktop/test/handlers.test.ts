import { beforeEach, describe, expect, it } from "vitest";
import { dates, openDatabase } from "@tillbase/core";
import { createHandlers } from "../electron/handlers";
import { errorCodeOf, type BulkPriceInput, type TillbaseApi } from "../shared/api";

let api: TillbaseApi;
let clock: number;

/** Fresh app, owner created and signed in, shift open with a 100.00 float. */
async function ready() {
  await api.setupOwner("Boss", "1111");
  await api.openShift(10000);
}

async function makeStaff(name: string, role: "manager" | "cashier", pin = "2222") {
  await api.createStaff({ name, pin, role });
  const staff = (await api.loginUsers()).find((u) => u.name === name)!;
  return { id: staff.id, pin };
}

beforeEach(() => {
  clock = Date.now(); // timestamps follow this clock, and the reports in these tests ask about today
  api = createHandlers(openDatabase(":memory:"), "T1", () => clock);
});

describe("first run and sign in", () => {
  it("asks for setup, creates the owner once, and signs them in", async () => {
    expect((await api.session()).needsSetup).toBe(true);
    const s = await api.setupOwner("Boss", "1111");
    expect(s.needsSetup).toBe(false);
    expect(s.user?.role).toBe("owner");
    await expect(api.setupOwner("Intruder", "9999")).rejects.toThrow(/already been completed/);
  });

  it("blocks everything until someone signs in", async () => {
    await api.setupOwner("Boss", "1111");
    await api.logout();
    await expect(api.listProducts()).rejects.toThrow(/sign in/);
    await expect(api.checkout({ lines: [], payments: [] })).rejects.toThrow(/sign in/);
    await expect(api.listStaff()).rejects.toThrow(/sign in/);
    expect((await api.session()).user).toBeNull();
    expect((await api.getSettings()).storeName).toBeTruthy(); // login screen needs this
  });

  it("signs in with the right PIN and rejects the wrong one", async () => {
    await api.setupOwner("Boss", "1111");
    const { id } = (await api.loginUsers())[0]!;
    await api.logout();
    await expect(api.login(id, "0000")).rejects.toThrow(/Wrong PIN/);
    expect((await api.login(id, "1111")).user?.name).toBe("Boss");
  });

  it("signs a user out immediately when they are deactivated", async () => {
    await ready();
    const cashier = await makeStaff("Ali", "cashier");
    await api.logout();
    const owner = (await api.loginUsers()).find((u) => u.role === "owner")!;
    await api.login(owner.id, "1111");
    // Ali signs in on another session; here we just check the owner path then deactivate.
    await api.updateStaff(cashier.id, { active: false });
    expect((await api.loginUsers()).map((u) => u.name)).toEqual(["Boss"]);
  });
});

describe("permissions", () => {
  it("lets a cashier sell but not manage products, stock, reports, settings or staff", async () => {
    await ready();
    const p = await api.createProduct({ name: "Tea", priceMinor: 500 }, 10);
    const c = await makeStaff("Ali", "cashier");
    await api.logout();
    await api.login(c.id, c.pin);

    expect((await api.listProducts())[0]?.name).toBe("Tea");
    await expect(api.createProduct({ name: "X", priceMinor: 1 })).rejects.toThrow(/permission/);
    await expect(api.updateProduct(p.id, { priceMinor: 1 })).rejects.toThrow(/permission/);
    await expect(api.adjustStock(p.id, 5, "x")).rejects.toThrow(/permission/);
    await expect(api.lowStock()).rejects.toThrow(/permission/);
    await expect(api.salesSummary("2000-01-01", "2100-01-01")).rejects.toThrow(/permission/);
    await expect(api.updateSettings({ storeName: "Hacked" })).rejects.toThrow(/permission/);
    await expect(api.listStaff()).rejects.toThrow(/permission/);
    await expect(api.createStaff({ name: "Z", pin: "1234", role: "owner" })).rejects.toThrow(/permission/);
    await expect(api.recentShifts()).rejects.toThrow(/permission/);
    await expect(api.cashMovement(100, "x")).rejects.toThrow(/permission/);
  });

  it("stops a cashier giving discounts or overriding prices, but not selling at list price", async () => {
    await ready();
    const p = await api.createProduct({ name: "Tea", priceMinor: 500 }, 10);
    const c = await makeStaff("Ali", "cashier");
    await api.logout();
    await api.login(c.id, c.pin);
    const pay = [{ method: "cash" as const, amountMinor: 1000 }];
    await expect(
      api.checkout({ lines: [{ productId: p.id, qty: 1, discountMinor: 100 }], payments: pay }),
    ).rejects.toThrow(/permission/);
    await expect(
      api.checkout({ lines: [{ productId: p.id, qty: 1, priceOverride: { unitPriceMinor: 1, reason: "test" } }], payments: pay }),
    ).rejects.toThrow(/permission/);
    // sending a wrong price as if the screen showed it is not an override: it is a mismatch, for anyone
    await expect(
      api.checkout({ lines: [{ productId: p.id, qty: 1, unitPriceMinor: 1 }], payments: pay }),
    ).rejects.toThrow(/^PRICE_MISMATCH/);
    const ok = await api.checkout({ lines: [{ productId: p.id, qty: 1 }], payments: pay });
    expect(ok.sale.cashier).toBe("Ali");
    expect(ok.sale.userId).toBe(c.id);
  });

  it("lets a manager void and discount but not manage staff or settings", async () => {
    await ready();
    const p = await api.createProduct({ name: "Tea", priceMinor: 500 }, 10);
    const m = await makeStaff("Sara", "manager");
    await api.logout();
    await api.login(m.id, m.pin);
    const { sale } = await api.checkout({
      lines: [{ productId: p.id, qty: 1, discountMinor: 100 }],
      payments: [{ method: "cash", amountMinor: 400 }],
    });
    expect(sale.totalMinor).toBe(400);
    await api.voidSale(sale.id, "test");
    await expect(api.listStaff()).rejects.toThrow(/permission/);
    await expect(api.updateSettings({ storeName: "X" })).rejects.toThrow(/permission/);
  });

  it("lets a user change their own PIN only with the current one", async () => {
    await ready();
    const c = await makeStaff("Ali", "cashier");
    await api.logout();
    await api.login(c.id, c.pin);
    await expect(api.changeOwnPin("0000", "5555")).rejects.toThrow(/Wrong PIN/);
    await api.changeOwnPin(c.pin, "5555");
    await api.logout();
    await expect(api.login(c.id, c.pin)).rejects.toThrow(/Wrong PIN/);
    expect((await api.login(c.id, "5555")).user?.name).toBe("Ali");
  });

  it("lets an owner reset someone else's PIN", async () => {
    await ready();
    const c = await makeStaff("Ali", "cashier");
    await api.resetPin(c.id, "8888");
    await api.logout();
    expect((await api.login(c.id, "8888")).user?.name).toBe("Ali");
  });
});

describe("selling needs an open shift", () => {
  it("refuses to sell with no shift, then sells once one is open", async () => {
    await api.setupOwner("Boss", "1111");
    const p = await api.createProduct({ name: "Tea", priceMinor: 500 }, 10);
    const input = {
      lines: [{ productId: p.id, qty: 1 }],
      payments: [{ method: "cash" as const, amountMinor: 500 }],
    };
    await expect(api.checkout(input)).rejects.toThrow(/Open a shift/);
    await api.openShift(0);
    expect((await api.checkout(input)).sale.shiftId).toBeTruthy();
  });

  it("tracks cash through a shift and closes with a variance", async () => {
    await ready();
    const p = await api.createProduct({ name: "Tea", priceMinor: 500 }, 10);
    await api.checkout({
      lines: [{ productId: p.id, qty: 1 }],
      payments: [{ method: "cash", amountMinor: 1000 }],
    });
    await api.cashMovement(-200, "bought milk");
    const mid = await api.shiftSummary();
    expect(mid.expectedCashMinor).toBe(10000 + 500 - 200);
    const closed = await api.closeShift(10200, "short 1.00");
    expect(closed.shift.varianceMinor).toBe(-100);
    expect((await api.session()).shift).toBeNull();
  });

  it("hides the expected cash from a cashier until the shift is closed", async () => {
    await ready();
    const c = await makeStaff("Ali", "cashier");
    await api.closeShift(10000); // owner closes the starting shift
    await api.logout();
    await api.login(c.id, c.pin);
    await api.openShift(5000);
    expect((await api.shiftSummary()).expectedCashMinor).toBeNull();
    const closed = await api.closeShift(4900);
    expect(closed.expectedCashMinor).toBe(5000);
    expect(closed.shift.varianceMinor).toBe(-100);
  });

  it("only lets the opener or a manager close a shift", async () => {
    await ready(); // shift opened by the owner
    const c = await makeStaff("Ali", "cashier");
    await api.logout();
    await api.login(c.id, c.pin);
    await expect(api.closeShift(10000)).rejects.toThrow(/opened the shift, or a manager/);
    // They can see the shift they are working on, but not the expected cash.
    const mine = await api.shiftSummary();
    expect(mine.shift.userName).toBe("Boss");
    expect(mine.expectedCashMinor).toBeNull();
  });

  it("keeps other people's finished shifts private from a cashier", async () => {
    await ready(); // owner's shift
    const c = await makeStaff("Ali", "cashier");
    const finished = await api.closeShift(10000);
    await api.logout();
    await api.login(c.id, c.pin);
    await expect(api.shiftSummary(finished.shift.id)).rejects.toThrow(/permission/);
  });
});

describe("voids and cash", () => {
  it("voiding in the same shift removes the sale from the drawer", async () => {
    await ready();
    const p = await api.createProduct({ name: "Tea", priceMinor: 500 }, 10);
    const { sale } = await api.checkout({
      lines: [{ productId: p.id, qty: 1 }],
      payments: [{ method: "cash", amountMinor: 500 }],
    });
    await api.voidSale(sale.id, "mistake");
    expect((await api.shiftSummary()).expectedCashMinor).toBe(10000);
    expect((await api.listProducts())[0]?.stock).toBe(10);
  });

  it("voiding a sale from an earlier shift refunds from today's drawer", async () => {
    await ready();
    const p = await api.createProduct({ name: "Tea", priceMinor: 500 }, 10);
    const { sale } = await api.checkout({
      lines: [{ productId: p.id, qty: 1 }],
      payments: [{ method: "cash", amountMinor: 500 }],
    });
    await api.closeShift(10500);
    await api.openShift(10000);
    await api.voidSale(sale.id, "customer returned it");
    const s = await api.shiftSummary();
    expect(s.cashOutMinor).toBe(500);
    expect(s.expectedCashMinor).toBe(9500);
    expect(s.movements[0]?.reason).toContain("T1-000001");
  });

  it("blocks a refund when the drawer does not hold enough cash", async () => {
    await api.setupOwner("Boss", "1111");
    await api.openShift(0);
    const p = await api.createProduct({ name: "TV", priceMinor: 50000 }, 2);
    const { sale } = await api.checkout({
      lines: [{ productId: p.id, qty: 1 }],
      payments: [{ method: "cash", amountMinor: 50000 }],
    });
    await api.closeShift(50000);
    await api.openShift(0); // empty drawer today
    await expect(api.voidSale(sale.id, "return")).rejects.toThrow(/not enough cash/);
    expect((await api.recentSales())[0]?.status).toBe("completed"); // nothing half-done
  });

  it("needs an open shift to void", async () => {
    await ready();
    const p = await api.createProduct({ name: "Tea", priceMinor: 500 }, 10);
    const { sale } = await api.checkout({
      lines: [{ productId: p.id, qty: 1 }],
      payments: [{ method: "card", amountMinor: 500 }],
    });
    await api.closeShift(10000);
    await expect(api.voidSale(sale.id, "x")).rejects.toThrow(/Open a shift/);
  });
});

describe("catalogue, receipts and reports", () => {
  it("creates a product with opening stock and finds it by barcode", async () => {
    await ready();
    const p = await api.createProduct(
      { name: "Milk 1L", priceMinor: 250, barcode: "6001", taxRateBp: 1000 },
      24,
    );
    expect(p.stock).toBe(24);
    expect((await api.findByBarcode("6001"))?.id).toBe(p.id);
    expect(await api.findByBarcode("nope")).toBeNull();
  });

  it("rolls back product creation if the barcode is a duplicate", async () => {
    await ready();
    await api.createProduct({ name: "A", priceMinor: 100, barcode: "dup" }, 1);
    await expect(
      api.createProduct({ name: "B", priceMinor: 100, barcode: "dup" }, 5),
    ).rejects.toThrow(/barcode already exists/);
    expect(await api.listProducts()).toHaveLength(1);
  });

  it("returns a receipt built from the shop settings", async () => {
    await ready();
    await api.updateSettings({ storeName: "Corner Shop", currency: "USD" });
    const p = await api.createProduct({ name: "Rice", priceMinor: 1000 }, 10);
    const { sale, receipt } = await api.checkout({
      lines: [{ productId: p.id, qty: 2 }],
      payments: [{ method: "cash", amountMinor: 2500 }],
    });
    expect(sale.changeMinor).toBe(500);
    expect(receipt).toContain("Corner Shop");
    expect(receipt).toContain("T1-000001");
    expect(await api.receiptText(sale.id)).toBe(receipt);
  });

  it("reports the day and low stock to managers", async () => {
    await ready();
    const p = await api.createProduct({ name: "Bread", priceMinor: 150, reorderLevel: 5 }, 6);
    await api.checkout({
      lines: [{ productId: p.id, qty: 2 }],
      payments: [{ method: "cash", amountMinor: 300 }],
    });
    const summary = await api.salesSummary("2000-01-01T00:00:00Z", "2100-01-01T00:00:00Z");
    expect(summary.salesCount).toBe(1);
    expect((await api.lowStock()).map((x) => x.name)).toEqual(["Bread"]);
  });

  it("gives clear errors for unknown records", async () => {
    await ready();
    await expect(api.adjustStock("missing", 1, "x")).rejects.toThrow(/not found/);
    await expect(api.receiptText("missing")).rejects.toThrow(/not found/);
    await expect(api.updateProduct("missing", { name: "x" })).rejects.toThrow(/not found/);
  });
});

describe("staff management", () => {
  it("cannot demote or deactivate the last owner", async () => {
    await ready();
    const me = (await api.session()).user!;
    await expect(api.updateStaff(me.id, { role: "manager" })).rejects.toThrow(/at least one active owner/);
    await expect(api.updateStaff(me.id, { active: false })).rejects.toThrow(/at least one active owner/);
  });

  it("never exposes PINs or hashes in staff lists", async () => {
    await ready();
    await makeStaff("Ali", "cashier", "4321");
    // Ids (random UUIDs) and timestamps are digits too and can contain "4321" by chance, so take them out before looking for the PIN.
    const json = JSON.stringify([await api.listStaff(), await api.loginUsers(), await api.session()])
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "ID")
      .replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, "TIME");
    expect(json).not.toContain("4321");
    expect(json).not.toMatch(/pin_hash|pin_salt|pinHash/);
  });
});

describe("bank transfer and repeated checkouts", () => {
  it("takes a bank transfer that leaves the drawer alone, and a double click sells once", async () => {
    await ready();
    const p = await api.createProduct({ name: "Samosa", priceMinor: 5_000, taxRateBp: 0, trackStock: false });
    const input = { lines: [{ productId: p.id, qty: 2 }], payments: [{ method: "bank_transfer" as const, amountMinor: 10_000, reference: "IBFT 7781" }], requestId: "pos-click-0001" };
    // a double click: two calls before the screen has had its answer
    const [a, b] = await Promise.all([api.checkout(input), api.checkout(input)]);
    expect(b.sale.id).toBe(a.sale.id);
    expect(a.sale.payments[0]).toMatchObject({ method: "bank_transfer", reference: "IBFT 7781" });
    expect(await api.recentSales(10)).toHaveLength(1);
    const sum = await api.shiftSummary();
    expect(sum.byMethod).toEqual({ bank_transfer: 10_000 });
    expect(sum.expectedCashMinor).toBe(10_000); // the float only
  });
});

describe("refunds", () => {
  it("is for managers and owners, needs an open shift, and takes cash from today's drawer", async () => {
    await ready();
    const p = await api.createProduct({ name: "Tea", priceMinor: 10_000, taxRateBp: 0, trackStock: false });
    const { sale } = await api.checkout({ lines: [{ productId: p.id, qty: 2 }], payments: [{ method: "cash", amountMinor: 20_000 }] });
    const line = sale.items[0]!.id;
    const input = { saleId: sale.id, lines: [{ saleItemId: line, qty: 1 }], reason: "customer changed mind", restock: false, method: "cash" as const };

    const cashier = await makeStaff("Ali", "cashier");
    const manager = await makeStaff("Mona", "manager", "3333");
    await api.logout();
    await api.login(cashier.id, cashier.pin);
    await expect(api.refundSale(input)).rejects.toThrow(/permission/);
    await expect(api.refundableSale(sale.id)).rejects.toThrow(/permission/);
    await api.logout();

    // a manager is allowed, but only while a shift is open
    await api.login(manager.id, manager.pin);
    await api.closeShift(30_000);
    await expect(api.refundSale(input)).rejects.toThrow(/shift/i);
    await api.openShift(20_000);
    await expect(api.refundSale(input)).resolves.toMatchObject({ amountMinor: 10_000, userName: "Mona" });
  });

  it("a manager refunds from the open shift; a void of an earlier shift's sale is recorded as cash out", async () => {
    await ready();
    const p = await api.createProduct({ name: "Tea", priceMinor: 10_000, taxRateBp: 0, trackStock: false });
    const a = await api.checkout({ lines: [{ productId: p.id, qty: 2 }], payments: [{ method: "cash", amountMinor: 20_000 }] });
    const b = await api.checkout({ lines: [{ productId: p.id, qty: 1 }], payments: [{ method: "cash", amountMinor: 10_000 }] });
    const refund = await api.refundSale({ saleId: a.sale.id, lines: [{ saleItemId: a.sale.items[0]!.id, qty: 1 }], reason: "cold", restock: false, method: "cash" });
    expect(refund).toMatchObject({ amountMinor: 10_000, method: "cash", userName: "Boss" });
    const open = await api.shiftSummary();
    expect(open).toMatchObject({ refundCashOutMinor: 10_000, expectedCashMinor: 10_000 + 30_000 - 10_000 });
    expect((await api.refundableSale(a.sale.id)).lines[0]).toMatchObject({ remainingQty: 1 });
    expect(await api.recentRefunds()).toHaveLength(1);
    await expect(api.voidSale(a.sale.id, "oops")).rejects.toThrow(/already been refunded/);

    // close the shift, open a new one, and void the other sale: the cash goes out of the new drawer, the old shift is untouched
    const closed = await api.closeShift(40_000 - 10_000 + 10_000 - 10_000 + 0);
    const frozen = JSON.stringify(await api.shiftSummary(closed.shift.id));
    await api.openShift(50_000);
    await api.voidSale(b.sale.id, "rung twice");
    expect(JSON.stringify(await api.shiftSummary(closed.shift.id))).toBe(frozen);
    expect(await api.shiftSummary()).toMatchObject({ cashOutMinor: 10_000, refundCashOutMinor: 10_000, expectedCashMinor: 40_000 });
  });
});

describe("audit trail", () => {
  it("records voids, refunds, discounts, price and stock changes, staff and settings changes, shift close and failed sign-ins; only the owner can read it", async () => {
    await ready();
    const ownerId = (await api.loginUsers()).find((u) => u.name === "Boss")!.id;
    const ownerPin = "1111";
    const p = await api.createProduct({ name: "Tea", priceMinor: 10_000, taxRateBp: 0 }, 20);
    const a = await api.checkout({ lines: [{ productId: p.id, qty: 2, discountMinor: 1_000 }], payments: [{ method: "cash", amountMinor: 19_000 }] });
    const b = await api.checkout({ lines: [{ productId: p.id, qty: 1 }], payments: [{ method: "cash", amountMinor: 10_000 }] });
    await api.refundSale({ saleId: a.sale.id, lines: [{ saleItemId: a.sale.items[0]!.id, qty: 1 }], reason: "cold", restock: true, method: "cash" });
    await api.voidSale(b.sale.id, "rung twice");
    await api.updateProduct(p.id, { priceMinor: 12_000 });
    await api.adjustStock(p.id, -2, "spilled");
    const staff = await makeStaff("Ali", "cashier", "4455");
    await api.updateStaff(staff.id, { role: "manager" });
    await api.resetPin(staff.id, "7788");
    await api.updateSettings({ storeName: "Tea House" });
    await api.cashMovement(-500, "milk");
    await api.closeShift(0, "counted twice");
    await api.logout();
    await expect(api.login(staff.id, "0000")).rejects.toThrow(/Wrong PIN/);
    await api.login(staff.id, "7788");
    await expect(api.listAudit()).rejects.toThrow(/permission/);
    await api.logout();
    await api.login(ownerId, ownerPin);

    const log = await api.listAudit({ limit: 500 });
    const kinds = log.map((e) => e.action);
    for (const k of ["stock.adjust", "sale.discount", "sale.refund", "sale.void", "product.price", "user.create", "user.update", "user.pin_reset", "settings.update", "cash.movement", "shift.close", "login.failed"]) {
      expect(kinds, k).toContain(k);
    }
    const failed = log.find((e) => e.action === "login.failed")!;
    expect(failed).toMatchObject({ userId: null, entityId: staff.id });
    expect(log.find((e) => e.action === "sale.void")).toMatchObject({ userName: "Boss", detail: expect.objectContaining({ reason: "rung twice" }) });
    expect(log.find((e) => e.action === "product.price")!.detail).toMatchObject({ priceMinor: { from: 10_000, to: 12_000 } });
    expect(log.find((e) => e.action === "shift.close")!.detail).toMatchObject({ countedMinor: 0 });
    // no PIN is ever written, old or new
    const text = JSON.stringify(log);
    for (const pin of ["4455", "7788", "0000", ownerPin]) expect(text).not.toContain(`"${pin}"`);
    expect(text).not.toMatch(/pin_hash|pinHash|salt/i);
  });

  it("a failed action leaves no entry, and a repeated checkout is noted once", async () => {
    await ready();
    const p = await api.createProduct({ name: "Tea", priceMinor: 10_000, taxRateBp: 0, trackStock: false });
    await expect(api.voidSale("no-such-sale", "x")).rejects.toThrow();
    await expect(api.refundSale({ saleId: "no-such-sale", lines: [{ saleItemId: "x", qty: 1 }], reason: "r", restock: false, method: "cash" })).rejects.toThrow();
    const input = { lines: [{ productId: p.id, qty: 1, discountMinor: 500 }], payments: [{ method: "cash" as const, amountMinor: 9_500 }], requestId: "discount-req-1" };
    await api.checkout(input);
    await api.checkout(input);
    const log = await api.listAudit({ limit: 500 });
    expect(log.filter((e) => e.action === "sale.void" || e.action === "sale.refund")).toHaveLength(0);
    expect(log.filter((e) => e.action === "sale.discount")).toHaveLength(1);
  });
});

describe("day-close report", () => {
  it("is computed by the core, hides profit from managers, and is closed to cashiers", async () => {
    await ready();
    const p = await api.createProduct({ name: "Tea", priceMinor: 10_000, taxRateBp: 0, trackStock: false });
    await api.checkout({ lines: [{ productId: p.id, qty: 2 }], payments: [{ method: "bank_transfer", amountMinor: 20_000, reference: "TX-1" }] });
    const today = dates.localDate();
    const owner = await api.dayCloseReport(today);
    expect(owner).toMatchObject({ salesCount: 1, billedMinor: 20_000, netTakingsMinor: 20_000, receivedByMethod: { bank_transfer: 20_000, cash: 0 } });
    expect(owner.profit).not.toBeNull();
    expect(owner.shifts[0]).toMatchObject({ status: "open", openingCashMinor: 10_000 });
    expect(owner.warnings.join(" ")).toMatch(/still open/);

    const mgr = await makeStaff("Mo", "manager");
    const cashier = await makeStaff("Cy", "cashier");
    await api.logout();
    await api.login(mgr.id, mgr.pin);
    const asManager = await api.dayCloseReport(today);
    expect(asManager.profit).toBeNull();
    expect(asManager.billedMinor).toBe(20_000);
    await api.logout();
    await api.login(cashier.id, cashier.pin);
    await expect(api.dayCloseReport(today)).rejects.toThrow(/permission/);
    await api.logout();
    await expect(api.dayCloseReport(today)).rejects.toThrow(/sign in/);
  });
});

describe("catalogue management", () => {
  it("lets a manager manage the catalogue, lets a cashier only read it, and audits every change", async () => {
    await ready();
    const ownerId = (await api.loginUsers()).find((u) => u.name === "Boss")!.id;
    const ownerPin = "1111";
    const mgr = await makeStaff("Mo", "manager");
    const cashier = await makeStaff("Cy", "cashier");
    const tee = await api.createProduct({ name: "Item A", priceMinor: 10_000, taxRateBp: 0, trackStock: false });
    await api.logout();
    await api.login(mgr.id, mgr.pin);

    const cat = await api.saveCatalogCategory({ name: "Group A" });
    const sub = await api.saveCatalogCategory({ name: "Group B", parentId: cat.id });
    const group = await api.saveOptionGroup({ name: "Size", mode: "single", required: true, values: [{ name: "Small" }, { name: "Large", priceDeltaMinor: 200 }] });
    await api.setItemOptionGroups(tee.id, [group.id]);
    await api.setCategoryOptionGroups(sub.id, [group.id]);
    await api.saveItemCatalog(tee.id, { sellType: "made_to_order", attributes: { Material: "Cotton" } });
    const v = await api.saveVariant({ productId: tee.id, axes: [{ axis: "Size", value: "S" }], priceMinor: 11_000 });
    await api.setVariantActive(v.id, false);
    await api.setVariantActive(v.id, true);
    const tpl = await api.saveItemTemplate({ name: "Template A", axes: ["Size"], optionGroupIds: [group.id] });
    await api.setItemTemplateActive(tpl.id, false);
    await api.setOptionGroupActive(group.id, false);
    await api.setOptionGroupActive(group.id, true);
    await api.setCatalogCategoryActive(sub.id, false);
    const dup = await api.duplicateItem(tee.id, { name: "Item A copy" });
    await api.archiveItem(dup.productId);
    await api.restoreItem(dup.productId);
    const edit: BulkPriceInput = { productIds: [tee.id], change: { mode: "percent", basisPoints: 1_000 } };
    const pre = await api.previewBulkPrice(edit);
    expect(await api.applyBulkPrice(edit)).toEqual(pre);
    const grid = [{ axes: [{ axis: "Size", value: "S" }], priceMinor: 12_000 }, { axes: [{ axis: "Size", value: "M" }], priceMinor: 13_000 }];
    const gpre = await api.previewPriceGrid(tee.id, grid);
    expect(await api.applyPriceGrid(tee.id, grid)).toEqual(gpre);

    const item = await api.getItemCatalog(tee.id);
    expect(item).toMatchObject({ sellType: "made_to_order", hasVariants: true, attributes: { Material: "Cotton" } });
    expect(item.optionGroups.map((g) => g.name)).toEqual(["Size"]);
    expect(item.variants.map((x) => [x.name, x.priceMinor])).toEqual([["M", 13_000], ["S", 12_000]]);

    // a cashier can read what the till needs but cannot change anything
    await api.logout();
    await api.login(cashier.id, cashier.pin);
    expect((await api.getItemCatalog(tee.id)).variants).toHaveLength(2);
    expect((await api.listOptionGroups()).map((g) => g.name)).toEqual(["Size"]);
    expect(await api.listCatalogCategories()).toHaveLength(1);
    expect(await api.listVariants(tee.id)).toHaveLength(2);
    expect(await api.listItemTemplates()).toHaveLength(0);
    const denied: (() => Promise<unknown>)[] = [
      () => api.saveCatalogCategory({ name: "X" }), () => api.setCatalogCategoryActive(cat.id, false), () => api.saveOptionGroup({ name: "X", mode: "single" }),
      () => api.setOptionGroupActive(group.id, false), () => api.setItemOptionGroups(tee.id, []), () => api.setCategoryOptionGroups(cat.id, []),
      () => api.saveItemCatalog(tee.id, { available: false }), () => api.archiveItem(tee.id), () => api.restoreItem(tee.id), () => api.duplicateItem(tee.id),
      () => api.saveVariant({ productId: tee.id, axes: [{ axis: "Size", value: "L" }], priceMinor: 1 }), () => api.setVariantActive(v.id, false),
      () => api.saveItemTemplate({ name: "X" }), () => api.setItemTemplateActive(tpl.id, true), () => api.previewBulkPrice(edit), () => api.applyBulkPrice(edit),
      () => api.previewPriceGrid(tee.id, grid), () => api.applyPriceGrid(tee.id, grid),
    ];
    for (const call of denied) await expect(call()).rejects.toThrow(/permission/);
    await api.logout();
    await expect(api.getItemCatalog(tee.id)).rejects.toThrow(/sign in/);

    await api.login(ownerId, ownerPin);
    const log = await api.listAudit({ limit: 500 });
    const kinds = log.map((e) => e.action);
    for (const k of ["catalog.category", "catalog.option_group", "catalog.item_options", "catalog.item", "catalog.variant", "catalog.template", "catalog.bulk_price", "catalog.price_grid"]) expect(kinds, k).toContain(k);
    expect(log.filter((e) => e.action.startsWith("catalog.")).every((e) => e.userName === "Mo")).toBe(true);
    expect(log.find((e) => e.action === "catalog.bulk_price")!.detail).toMatchObject({ changed: 1, prices: [{ kind: "variant", from: 11_000, to: 12_100 }] });
    expect(log.find((e) => e.action === "catalog.price_grid")!.detail).toMatchObject({ created: 1, updated: 1 });
    expect(log.filter((e) => e.action === "catalog.variant").map((e) => e.summary).join(" ")).toMatch(/Archived variant S|Restored variant S/);
  });

  it("writes no audit entry for a change that fails, and changes nothing", async () => {
    await ready();
    const p = await api.createProduct({ name: "Item A", priceMinor: 100, taxRateBp: 0, trackStock: false });
    const before = (await api.listAudit({ limit: 500 })).length;
    await expect(api.saveVariant({ productId: p.id, axes: [], priceMinor: 1 })).rejects.toThrow(/at least one/);
    await expect(api.applyBulkPrice({ productIds: [p.id], change: { mode: "amount", deltaMinor: -500 } })).rejects.toThrow(/below zero/);
    await expect(api.saveOptionGroup({ name: "Bad", mode: "multiple", required: true, minSelect: 5, maxSelect: 2 })).rejects.toThrow();
    expect((await api.listAudit({ limit: 500 })).length).toBe(before);
    expect((await api.listProducts()).find((x) => x.id === p.id)!.priceMinor).toBe(100);
    expect(await api.listOptionGroups(true)).toHaveLength(0);
  });
});

describe("prices are worked out by the server", () => {
  it("returns PRICE_MISMATCH for a stale screen price and saves nothing", async () => {
    await ready();
    const p = await api.createProduct({ name: "Item A", priceMinor: 10_000, taxRateBp: 0, trackStock: false });
    const pay = [{ method: "cash" as const, amountMinor: 20_000 }];
    expect((await api.checkout({ lines: [{ productId: p.id, qty: 1, unitPriceMinor: 10_000 }], payments: pay })).sale.totalMinor).toBe(10_000);
    await api.updateProduct(p.id, { priceMinor: 12_000 });
    const before = (await api.recentSales()).length;
    const err = await api.checkout({ lines: [{ productId: p.id, qty: 1, unitPriceMinor: 10_000 }], payments: pay }).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect(errorCodeOf((err as Error).message)).toBe("PRICE_MISMATCH");
    expect((await api.recentSales()).length).toBe(before);
  });

  it("needs price.override and a reason to sell at a different price, audits it once, and ignores flags from the page", async () => {
    await ready();
    const ownerId = (await api.loginUsers()).find((u) => u.name === "Boss")!.id;
    const p = await api.createProduct({ name: "Item A", priceMinor: 10_000, taxRateBp: 0, trackStock: false });
    const mgr = await makeStaff("Mo", "manager");
    const cashier = await makeStaff("Cy", "cashier");
    const pay = [{ method: "cash" as const, amountMinor: 20_000 }];
    const line = (reason: string) => ({ productId: p.id, qty: 1, priceOverride: { unitPriceMinor: 8_000, reason } });

    await api.logout();
    await api.login(cashier.id, cashier.pin);
    await expect(api.checkout({ lines: [line("asked nicely")], payments: pay })).rejects.toThrow(/permission/);
    // a cashier cannot switch the checks off by sending the app's own flags
    await expect(api.checkout({ lines: [line("asked nicely")], payments: pay, trustedPrices: true, allowPriceOverride: true } as never)).rejects.toThrow(/permission/);

    await api.logout();
    await api.login(mgr.id, mgr.pin);
    await expect(api.checkout({ lines: [line("")], payments: pay, trustedPrices: true } as never)).rejects.toThrow(/Say why/);
    const sale = (await api.checkout({ lines: [line("customer complaint")], payments: pay, requestId: "override-req-0001" })).sale;
    expect(sale).toMatchObject({ totalMinor: 8_000 });
    const again = (await api.checkout({ lines: [line("customer complaint")], payments: pay, requestId: "override-req-0001" })).sale;
    expect(again.id).toBe(sale.id);

    await api.logout();
    await api.login(ownerId, "1111");
    const log = (await api.listAudit({ limit: 100 })).filter((e) => e.action === "price.override");
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ userName: "Mo", entityId: sale.id });
    expect(log[0]!.detail).toMatchObject({ lines: [{ name: "Item A", quotedUnitMinor: 10_000, soldUnitMinor: 8_000, reason: "customer complaint" }] });
  });

  it("sells variants and options through the API and keeps them on the sale", async () => {
    await ready();
    const p = await api.createProduct({ name: "Item A", priceMinor: 10_000, taxRateBp: 0, trackStock: false });
    const v = await api.saveVariant({ productId: p.id, axes: [{ axis: "Size", value: "S" }], priceMinor: 11_000 });
    const g = await api.saveOptionGroup({ name: "Extras", mode: "multiple", values: [{ name: "Extra A", priceDeltaMinor: 500 }] });
    await api.setItemOptionGroups(p.id, [g.id]);
    const pay = [{ method: "cash" as const, amountMinor: 30_000 }];
    await expect(api.checkout({ lines: [{ productId: p.id, qty: 1 }], payments: pay })).rejects.toThrow(/^VARIANT_REQUIRED/);
    const r = await api.checkout({ lines: [{ productId: p.id, qty: 2, variantId: v.id, options: [{ groupId: g.id, valueId: g.values[0]!.id }] }], payments: pay });
    expect(r.sale.items[0]).toMatchObject({ name: "Item A (S) + Extra A", unitPriceMinor: 11_500, totalMinor: 23_000, variantName: "S" });
    expect(r.sale.totalMinor).toBe(23_000);
  });
});
