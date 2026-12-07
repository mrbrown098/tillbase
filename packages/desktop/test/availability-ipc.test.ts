import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, type Db } from "@tillbase/core";
import { createHandlers } from "../electron/handlers";
import { errorCodeOf, type TillbaseApi } from "../shared/api";

let api: TillbaseApi;
let db: Db;
let clock = new Date(2026, 11, 7, 10, 0).getTime(); // Monday 10:00 shop time

beforeEach(async () => {
  db = openDatabase(":memory:");
  clock = new Date(2026, 11, 7, 10, 0).getTime();
  api = createHandlers(db, "T1", () => clock);
  await api.setupOwner("Boss", "1111");
  await api.openShift(10_000);
});

const codeOf = async (p: Promise<unknown>) => p.then(() => null, (e: Error) => errorCodeOf(e.message));

describe("availability over the API", () => {
  it("a schedule blocks quote and checkout outside its window, and posCatalog shows why", async () => {
    const a = await api.createProduct({ name: "Item A", priceMinor: 500, trackStock: false });
    await api.saveAvailabilityRules(a.id, null, [{ days: [1], start: "06:00", end: "11:00" }]);
    await expect(api.quoteItem({ productId: a.id, variantId: null, qty: 1, selections: [] })).resolves.toMatchObject({ totalMinor: 500 });
    clock = new Date(2026, 11, 7, 11, 30).getTime();
    expect(await codeOf(api.quoteItem({ productId: a.id, variantId: null, qty: 1, selections: [] }))).toBe("ITEM_NOT_AVAILABLE");
    expect(await codeOf(api.checkout({ lines: [{ productId: a.id, qty: 1 }], payments: [{ method: "cash", amountMinor: 500 }] }))).toBe("ITEM_NOT_AVAILABLE");
    const row = (await api.posCatalog()).items.find((i) => i.id === a.id)!;
    expect(row).toMatchObject({ available: false });
    expect(row.unavailableReason).toMatch(/only sold Mon 06:00-11:00/);
    expect((await api.getAvailability(a.id)).item).toMatchObject([{ days: [1], start: "06:00", end: "11:00" }]);
  });

  it("the counter can mark items sold out for today in one call; it is audited and ends at midnight", async () => {
    const a = await api.createProduct({ name: "Item A", priceMinor: 500, trackStock: false });
    const b = await api.createProduct({ name: "Item B", priceMinor: 300, trackStock: false });
    const r = await api.setSoldOut({ targets: [{ productId: a.id }, { productId: b.id }], soldOut: true });
    expect(r).toEqual({ changed: 2, names: ["Item A", "Item B"] });
    expect(await codeOf(api.quoteItem({ productId: b.id, variantId: null, qty: 1, selections: [] }))).toBe("ITEM_NOT_AVAILABLE");
    expect((await api.getAvailability(a.id)).soldOutToday).toBe(true);
    expect((await api.listAudit({})).some((e) => e.action === "catalog.availability" && /Sold out today: Item A, Item B/.test(e.summary))).toBe(true);
    clock = new Date(2026, 11, 8, 0, 0).getTime();
    await expect(api.quoteItem({ productId: b.id, variantId: null, qty: 1, selections: [] })).resolves.toBeTruthy();
    expect((await api.getAvailability(a.id)).soldOutToday).toBe(false);
  });

  it("cashiers may mark things sold out but not set schedules; signed-out callers may do neither", async () => {
    const a = await api.createProduct({ name: "Item A", priceMinor: 500, trackStock: false });
    await api.createStaff({ name: "Cy", pin: "2222", role: "cashier" });
    const cy = (await api.loginUsers()).find((u) => u.name === "Cy")!;
    await api.logout();
    await expect(api.setSoldOut({ targets: [{ productId: a.id }], soldOut: true })).rejects.toThrow();
    await expect(api.getAvailability(a.id)).rejects.toThrow();
    await api.login(cy.id, "2222");
    await expect(api.setSoldOut({ targets: [{ productId: a.id }], soldOut: true })).resolves.toMatchObject({ changed: 1 });
    await expect(api.saveAvailabilityRules(a.id, null, [{ days: [1], start: "06:00", end: "11:00" }])).rejects.toThrow(/permission/);
  });

  it("is all or nothing, and does not note an audit entry when nothing changed", async () => {
    const a = await api.createProduct({ name: "Item A", priceMinor: 500, trackStock: false });
    await expect(api.setSoldOut({ targets: [{ productId: a.id }, { productId: "nope" }], soldOut: true })).rejects.toThrow(/not found/);
    expect((await api.getAvailability(a.id)).soldOutToday).toBe(false);
    await api.setSoldOut({ targets: [{ productId: a.id }], soldOut: true });
    const n = (await api.listAudit({})).length;
    await api.setSoldOut({ targets: [{ productId: a.id }], soldOut: true });
    expect((await api.listAudit({})).length).toBe(n);
  });

  it("an order taken in time can still be paid after its item sold out or its window closed", async () => {
    const a = await api.createProduct({ name: "Item A", priceMinor: 500, taxRateBp: 0, trackStock: false });
    await api.saveAvailabilityRules(a.id, null, [{ days: [1], start: "06:00", end: "11:00" }]);
    const o = await api.createOrder({ type: "takeaway" });
    await api.addOrderItem(o.id, { productId: a.id, qty: 1 });
    clock = new Date(2026, 11, 7, 11, 30).getTime();
    await api.setSoldOut({ targets: [{ productId: a.id }], soldOut: true, scope: "until_restocked" });
    const paid = await api.payOrder(o.id, [{ method: "cash", amountMinor: 500 }]);
    expect(paid.sale.totalMinor).toBe(500);
  });
});
