import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase } from "@tillbase/core";
import { createHandlers } from "../electron/handlers";
import { channels, type TillbaseApi } from "../shared/api";

let api: TillbaseApi;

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
  api = createHandlers(openDatabase(":memory:"), "T1", () => Date.parse("2026-12-01T08:00:00Z"));
  await api.setupOwner("Boss", "1111");
});

describe("wiring", () => {
  it("every retail method is a channel and a handler", () => {
    for (const n of ["listItemBarcodes", "addItemBarcode", "removeItemBarcode", "setSoldByWeight", "weighItem", "createStockCount", "listStockCounts", "getStockCount", "recordStockCount", "clearStockCountLine", "postStockCount", "cancelStockCount", "stockCountSheetText", "printStockCountSheet"]) {
      expect(channels).toContain(n);
      expect(typeof (api as unknown as Record<string, unknown>)[n]).toBe("function");
    }
    for (const k of Object.keys(api)) expect(channels).toContain(k);
  });
});

describe("permissions", () => {
  it("cashier scans and weighs; manager manages codes, weighing and counts", async () => {
    const a = await api.createProduct({ name: "Item A", priceMinor: 500, trackStock: true });
    const no = /do not have permission/;
    await signInAs("Ali", "cashier");
    expect(await api.listItemBarcodes(a.id)).toEqual([]);
    await expect(api.addItemBarcode(a.id, "111")).rejects.toThrow(no);
    await expect(api.setSoldByWeight(a.id, true)).rejects.toThrow(no);
    await expect(api.createStockCount({ name: "Count A" })).rejects.toThrow(no);
    await signInAs("Mo", "manager");
    await api.addItemBarcode(a.id, "111");
    expect((await api.findByBarcode("111"))?.id).toBe(a.id);
    expect((await api.lookupCode("111"))?.product.id).toBe(a.id);
    await api.removeItemBarcode("111");
    expect(await api.findByBarcode("111")).toBeNull();
    await api.logout();
    await expect(api.weighItem(a.id, 1)).rejects.toThrow(/sign in/);
  });
});

describe("weighed items", () => {
  it("set up, weigh, sell by the gram", async () => {
    const b = await api.createProduct({ name: "Item B", priceMinor: 45_000, unit: "kg", trackStock: true });
    await api.adjustStock(b.id, 10, "purchase");
    await api.openShift(0);
    expect((await api.setSoldByWeight(b.id, true)).soldByWeight).toBe(true);
    const w = await api.weighItem(b.id, "ST,GS,+001.234kg");
    expect(w.lineTotalMinor).toBe(55_530);
    const r = await api.checkout({ lines: [{ productId: b.id, qty: w.qty }], payments: [{ method: "cash", amountMinor: w.lineTotalMinor }] });
    expect(r.sale.totalMinor).toBe(55_530);
    expect((await api.listProducts()).find((p) => p.id === b.id)!.stock).toBe(8.766);
    const audit = (await api.listAudit({})).map((e) => e.action);
    expect(audit).toContain("product.sold_by_weight");
  });
});

describe("stock count", () => {
  it("counts, posts, adjusts and audits; sheet text prints", async () => {
    const a = await api.createProduct({ name: "Item A", priceMinor: 500, trackStock: true });
    await api.adjustStock(a.id, 10, "purchase");
    await signInAs("Mo", "manager");
    const sheet = await api.createStockCount({ name: "Count A" });
    expect(await api.stockCountSheetText(sheet.id, 32)).toContain("Item A");
    await api.recordStockCount(sheet.id, { productId: a.id }, 7);
    const done = await api.postStockCount(sheet.id);
    expect(done.status).toBe("posted");
    expect((await api.listProducts()).find((p) => p.id === a.id)!.stock).toBe(7);
    expect((await api.listStockCounts("posted")).length).toBe(1);
    await expect(api.postStockCount(sheet.id)).rejects.toThrow(/already posted/);
    await signInAs("Boss", "owner");
    const actions = (await api.listAudit({})).map((e) => e.action);
    expect(actions).toEqual(expect.arrayContaining(["stockcount.create", "stockcount.post"]));
  });
});
