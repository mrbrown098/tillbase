import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase } from "@tillbase/core";
import { createHandlers } from "../electron/handlers";
import type { TillbaseApi } from "../shared/api";

let api: TillbaseApi;
let backups: number;
let backupFails: boolean;

const FILE = ["item,category,track_stock,option1_name,option1_value,sku,price,cost", "Item A,Group A,no,,,A-1,10.00,4.00", "Item B,Group A,no,Size,S,B-S,12.00,5.00", "Item B,,,Size,M,B-M,14.00,6.00"].join("\n");

beforeEach(async () => {
  backups = 0;
  backupFails = false;
  api = createHandlers(openDatabase(":memory:"), "T1", () => 1_000_000, {
    backup: async () => {
      if (backupFails) throw new Error("disk full");
      backups++;
      return "tillbase-backup-test.db";
    },
  });
  await api.setupOwner("Boss", "1111");
});

async function asCashier() {
  await api.createStaff({ name: "Cy", pin: "2222", role: "cashier" });
  const cy = (await api.loginUsers()).find((u) => u.name === "Cy")!;
  await api.logout();
  await api.login(cy.id, "2222");
}

describe("catalogue CSV v2 through the API", () => {
  it("needs products.manage for every method", async () => {
    await asCashier();
    for (const call of [() => api.catalogCsvTemplate(), () => api.exportCatalogCsv(), () => api.previewCatalogCsv(FILE), () => api.importCatalogCsv(FILE), () => api.lastCatalogImport(), () => api.undoCatalogImport()]) {
      await expect(call()).rejects.toThrow(/permission/);
    }
  });

  it("will not import a file that was not previewed, or import one preview twice", async () => {
    await expect(api.importCatalogCsv(FILE)).rejects.toThrow(/look over the preview/);
    await api.previewCatalogCsv(FILE);
    await expect(api.importCatalogCsv(FILE, { skipBadRows: true })).rejects.toThrow(/look over the preview/);
    await api.previewCatalogCsv(FILE);
    await api.importCatalogCsv(FILE);
    await expect(api.importCatalogCsv(FILE)).rejects.toThrow(/look over the preview/);
    expect(backups).toBe(1);
  });

  it("takes a backup first, and an import equals its preview", async () => {
    const preview = await api.previewCatalogCsv(FILE);
    expect(backups).toBe(0);
    expect((await api.listProducts()).length).toBe(0);
    const real = await api.importCatalogCsv(FILE, {}, "menu.csv");
    expect(backups).toBe(1);
    expect({ ...real, dryRun: 0, nothingWritten: 0, batchId: 0 }).toEqual({ ...preview, dryRun: 0, nothingWritten: 0, batchId: 0 });
    expect((await api.listProducts()).map((p) => p.name).sort()).toEqual(["Item A", "Item B"]);
    expect(await api.lastCatalogImport()).toMatchObject({ fileName: "menu.csv", backupName: "tillbase-backup-test.db", userName: "Boss", created: 4 });
  });

  it("does not import when the backup fails", async () => {
    await api.previewCatalogCsv(FILE);
    backupFails = true;
    await expect(api.importCatalogCsv(FILE)).rejects.toThrow(/backup before it failed: disk full/);
    expect((await api.listProducts()).length).toBe(0);
    expect(await api.lastCatalogImport()).toBeNull();
  });

  it("audits the import and the undo, and undo puts everything back", async () => {
    await api.previewCatalogCsv(FILE);
    await api.importCatalogCsv(FILE, {}, "menu.csv");
    const undone = await api.undoCatalogImport();
    expect(undone).toMatchObject({ removed: 5, restored: 0 });
    expect((await api.listProducts()).length).toBe(0);
    expect(await api.lastCatalogImport()).toBeNull();
    const log = await api.listAudit({ limit: 100 });
    expect(log.find((e) => e.action === "catalog.import")).toMatchObject({ userName: "Boss", detail: { file: "menu.csv", rows: 3, itemsCreated: 2, variantsCreated: 2, backup: "tillbase-backup-test.db" } });
    expect(log.some((e) => e.action === "catalog.import_undo")).toBe(true);
  });

  it("a refused import (bad row) saves and audits nothing, but still tells the person why", async () => {
    const bad = FILE + "\nItem C,,no,,,,oops,";
    const preview = await api.previewCatalogCsv(bad);
    expect(preview.failed).toBe(1);
    const real = await api.importCatalogCsv(bad);
    expect(real.nothingWritten).toBe(true);
    expect(real.issues[0]).toMatchObject({ row: 5, column: "price" });
    expect((await api.listProducts()).length).toBe(0);
    expect((await api.listAudit({ limit: 100 })).some((e) => e.action === "catalog.import")).toBe(false);
  });

  it("refuses a file over 12 MB and anything that is not text", async () => {
    await expect(api.previewCatalogCsv("x".repeat(12_000_001))).rejects.toThrow(/too big/);
    await expect(api.previewCatalogCsv(5 as never)).rejects.toThrow(/Choose a CSV file/);
  });

  it("exports a file that imports back as no change", async () => {
    await api.previewCatalogCsv(FILE);
    await api.importCatalogCsv(FILE);
    const out = await api.exportCatalogCsv();
    const again = await api.previewCatalogCsv(out);
    expect(again).toMatchObject({ itemsCreated: 0, variantsCreated: 0, failed: 0, itemsUpdated: 0, variantsUpdated: 0 });
    expect((await api.catalogCsvTemplate()).includes("Item A")).toBe(true);
  });
});
