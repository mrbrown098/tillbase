import { existsSync, mkdtempSync, readdirSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ProductCsvService, ProductService, SaleService, backupDatabase, checkComputer, openDatabase, pathProblems, restoreFromBackup, listBackups } from "../src/index.js";

// These run on the Windows, macOS and Linux runners alike. Each checks something that differs between systems:
// folder names with spaces and non-Latin letters, characters that are not allowed in file names, line endings,
// and where the data folder lives.

const made: string[] = [];
const fresh = (name: string) => { const d = join(mkdtempSync(join(tmpdir(), "tb-os-")), name); mkdirSync(d, { recursive: true }); made.push(d); return d; };
afterEach(() => { for (const d of made.splice(0)) rmSync(join(d, ".."), { recursive: true, force: true }); });

describe("data and backups in awkward folders", () => {
  for (const name of ["My Shop (main)", "دکان Café 店", "a'b&c;d"]) {
    it(`works in a folder called "${name}": open, sell, back up, restore`, async () => {
      const dir = fresh(name);
      const file = join(dir, "shop.db");
      const db = openDatabase(file);
      expect(db.pragma("journal_mode", { simple: true })).toBe("wal");
      expect(db.pragma("synchronous", { simple: true })).toBe(2);
      const p = new ProductService(db).create({ name: "Item A", priceMinor: 500, trackStock: false }).id;
      new SaleService(db, "T1").checkout({ lines: [{ productId: p, qty: 1 }], payments: [{ method: "cash", amountMinor: 500 }] });
      const backupDir = join(dir, "Backups & copies");
      const backup = await backupDatabase(db, backupDir);
      // the backup's name has no character Windows refuses
      expect(backup.slice(backupDir.length + 1)).toMatch(/^tillbase-\d{4}-\d{2}-\d{2}\.sqlite$/);
      expect(listBackups(backupDir).map((b) => b.name)).toEqual([backup.slice(backupDir.length + 1)]);
      new SaleService(db, "T1").checkout({ lines: [{ productId: p, qty: 1 }], payments: [{ method: "cash", amountMinor: 500 }] });
      restoreFromBackup({ dbPath: file, backupFile: backup, closeLive: () => db.close() });
      const back = openDatabase(file);
      expect(back.prepare("SELECT COUNT(*) AS n FROM sales").get()).toEqual({ n: 1 });
      back.close();
      expect(readdirSync(dir).some((f) => f.endsWith(".partial"))).toBe(false);
    });
  }
});

describe("spreadsheet files from each system", () => {
  const rows = "name,price\r\nItem A,1.00\r\nItem B,2.50\r\n";
  it("reads Windows (CRLF), Mac and Unix line ends and a byte-order mark the same way", () => {
    for (const text of [rows, rows.replace(/\r\n/g, "\n"), rows.replace(/\r\n/g, "\r"), `\uFEFF${rows}`]) {
      const db = openDatabase(":memory:");
      const r = new ProductCsvService(db).importCsv(text);
      expect([r.created, r.updated]).toEqual([2, 0]);
      expect(new ProductService(db).list().map((p) => [p.name, p.priceMinor]).sort()).toEqual([["Item A", 100], ["Item B", 250]]);
    }
  });
  it("exports with names that survive a round trip, including quotes, commas and non-Latin letters", () => {
    const db = openDatabase(":memory:");
    new ProductService(db).create({ name: 'Item "A", large دکان', priceMinor: 100, trackStock: false });
    const csv = new ProductCsvService(db).exportCsv({});
    const other = openDatabase(":memory:");
    new ProductCsvService(other).importCsv(csv);
    expect(new ProductService(other).list().map((p) => p.name)).toEqual(['Item "A", large دکان']);
  });
});

describe("where the data folder is", () => {
  it("flags cloud-synced folders on every system, whatever system the path is for", () => {
    const bad: [string, string][] = [
      ["C:\\Users\\Ali\\OneDrive\\Documents\\Tillbase", "win32"],
      ["C:\\Users\\Ali\\OneDrive - Shop Ltd\\Tillbase", "win32"],
      ["C:\\Users\\Ali\\Dropbox\\Tillbase", "win32"],
      ["/Users/ali/Library/Mobile Documents/com~apple~CloudDocs/Tillbase", "darwin"],
      ["/Users/ali/Google Drive/Tillbase", "darwin"],
      ["/home/ali/Nextcloud/Tillbase", "linux"],
      ["/home/ali/Dropbox (Personal)/Tillbase", "linux"],
    ];
    for (const [p, os] of bad) expect(pathProblems(p, os).map((f) => f.code), p).toContain("synced_folder");
    const fine: [string, string][] = [
      ["C:\\Users\\Ali\\AppData\\Roaming\\Tillbase", "win32"], ["C:\\TillbaseData", "win32"],
      ["/Users/ali/Library/Application Support/Tillbase", "darwin"], ["/home/ali/.config/Tillbase", "linux"],
      ["/home/ali/Boxing/Tillbase", "linux"], ["/home/ali/DropboxLike/x", "linux"],
    ];
    for (const [p, os] of fine) expect(pathProblems(p, os), p).toEqual([]);
  });

  it("flags network shares and very long paths on Windows, and mounted disks elsewhere", () => {
    expect(pathProblems("\\\\server\\share\\Tillbase", "win32").map((f) => f.code)).toEqual(["network_share"]);
    expect(pathProblems("\\\\?\\C:\\Tillbase", "win32")).toEqual([]);
    expect(pathProblems(`C:\\${"a".repeat(210)}`, "win32").map((f) => f.code)).toEqual(["long_path"]);
    expect(pathProblems("/Volumes/Shared/Tillbase", "darwin").map((f) => f.code)).toEqual(["external_volume"]);
    expect(pathProblems("/mnt/nas/Tillbase", "linux").map((f) => f.code)).toEqual(["external_volume"]);
  });

  it("checks a real folder on this computer: writable, with space, leaves nothing behind", () => {
    const dir = fresh("data");
    const r = checkComputer({ dataDir: dir });
    expect(r.ok).toBe(true);
    expect(r.findings.map((f) => f.code)).toEqual(expect.arrayContaining(["writable", "disk_space"]));
    expect(r.summary).toBe("This computer is fine for Tillbase.");
    expect(readdirSync(dir)).toEqual([]);
  });

  it("creates a missing data folder, and says so in plain words when a folder cannot be made", () => {
    const dir = fresh("data");
    const made1 = checkComputer({ dataDir: join(dir, "new", "inner") });
    expect(made1.ok).toBe(true);
    expect(existsSync(join(dir, "new", "inner"))).toBe(true);
    writeFileSync(join(dir, "a-file"), "x");
    const r = checkComputer({ dataDir: join(dir, "a-file", "inner") }); // a folder cannot be made inside a file, on any system
    expect(r.ok).toBe(false);
    expect(r.findings.find((f) => f.code === "not_writable")?.message).toMatch(/cannot save/);
    expect(r.summary).toBe("Found 1 problem with this computer. Fix it before relying on Tillbase.");
  });
});
