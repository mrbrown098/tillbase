import { beforeEach, describe, expect, it } from "vitest";
import { CatalogCsvService, InventoryService, VariantStockService, openDatabase, parseCsv, type Db } from "../src/index.js";

let db: Db;
let csv: CatalogCsvService;
let stock: VariantStockService;
let inventory: InventoryService;

beforeEach(() => {
  db = openDatabase(":memory:");
  csv = new CatalogCsvService(db);
  stock = new VariantStockService(db);
  inventory = new InventoryService(db);
});

const HEAD = "item,track_stock,option1_name,option1_value,price";
const SIZES = [HEAD, "Item A,yes,Size,S,10.00", "Item A,,Size,M,12.00", "Item A,,Size,L,14.00"].join("\n");
const idOf = (name: string) => (db.prepare("SELECT id FROM products WHERE name = ?").get(name) as { id: string }).id;
const vid = (item: string, v: string) => (db.prepare("SELECT id FROM variants WHERE product_id = ? AND name LIKE ?").get(idOf(item), `%${v}`) as { id: string }).id;
const levels = (item: string) => Object.fromEntries(stock.get(idOf(item)).variants.map((v) => [v.name.split(" ").pop()!, v.stock]));
const movements = () => db.prepare("SELECT COUNT(*) FROM stock_movements").pluck().get() as number;

/** Item A with versions S, M and L, switched on to keep stock per version: S 5, M 0, L 3 (so the item holds 8). */
function setUp() {
  expect(csv.importCsv(SIZES).issues).toEqual([]);
  const id = idOf("Item A");
  inventory.adjust(id, 8, "count");
  stock.enable(id, [{ variantId: vid("Item A", "S"), qty: 5 }, { variantId: vid("Item A", "L"), qty: 3 }]);
  return id;
}
const withStock = (...lines: string[]) => [`${HEAD},version_stock`, ...lines].join("\n");

describe("catalogue CSV: the optional version_stock column (export)", () => {
  it("is not in an ordinary export, so existing files and habits are unchanged", () => {
    setUp();
    expect(csv.exportCsv().split("\n")[0]).not.toContain("version_stock");
  });
  it("adds each version's stock for an item that keeps stock per version, and leaves other rows blank", () => {
    setUp();
    csv.importCsv([HEAD, "Item B,yes,,,5.00", "Item C,yes,Size,S,1.00", "Item C,,Size,M,2.00"].join("\n"));
    const rows = parseCsv(csv.exportCsv({ versionStock: true }));
    const head = rows[0]!;
    expect(head[head.length - 1]).toBe("version_stock");
    const col = head.length - 1;
    const byRow = rows.slice(1).map((r) => [r[head.indexOf("item")], r[head.indexOf("option1_value")], r[col]]);
    expect(byRow).toEqual([["Item A", "L", "3"], ["Item A", "M", "0"], ["Item A", "S", "5"], ["Item B", "", ""], ["Item C", "M", ""], ["Item C", "S", ""]]);
  });
});

describe("catalogue CSV: the optional version_stock column (import)", () => {
  it("sets each version to the stated level, with one tagged adjustment per change; the item's total follows", () => {
    const id = setUp();
    const before = movements();
    const r = csv.importCsv(withStock("Item A,,Size,S,10.00,9", "Item A,,Size,M,12.00,4", "Item A,,Size,L,14.00,3"));
    expect(r.issues).toEqual([]);
    expect(r).toMatchObject({ stockChanged: 2, variantsUpdated: 2, unchanged: 1, failed: 0 });
    expect(r.rows.map((x) => x.action)).toEqual(["update", "update", "unchanged"]);
    expect(levels("Item A")).toEqual({ S: 9, M: 4, L: 3 });
    expect(stock.get(id)).toMatchObject({ total: 16, unassigned: 0 });
    expect(movements()).toBe(before + 2);
    expect(db.prepare("SELECT qty_delta, reason, ref_type, ref_id FROM stock_movements WHERE ref_type = 'csv_import' ORDER BY rowid").all()).toEqual([
      { qty_delta: 4, reason: "csv import", ref_type: "csv_import", ref_id: r.batchId },
      { qty_delta: 4, reason: "csv import", ref_type: "csv_import", ref_id: r.batchId },
    ]);
  });
  it("can lower a level, leaves a blank cell alone, and a second run of the same file changes nothing", () => {
    setUp();
    const f = withStock("Item A,,Size,S,10.00,1", "Item A,,Size,M,12.00,", "Item A,,Size,L,14.00,3");
    expect(csv.importCsv(f)).toMatchObject({ stockChanged: 1 });
    expect(levels("Item A")).toEqual({ S: 1, M: 0, L: 3 });
    const again = csv.importCsv(f);
    expect(again).toMatchObject({ stockChanged: 0, unchanged: 3, batchId: null });
    const out = parseCsv(csv.exportCsv({ versionStock: true }));
    expect(out.slice(1).map((r) => [r[out[0]!.indexOf("option1_value")], r[out[0]!.length - 1]])).toEqual([["L", "3"], ["M", "0"], ["S", "1"]]);
  });
  it("a file exported with the column imports back as no change at all", () => {
    setUp();
    const r = csv.importCsv(csv.exportCsv({ versionStock: true }));
    expect(r).toMatchObject({ stockChanged: 0, failed: 0, unchanged: 3, nothingWritten: true });
  });
  it("a preview shows what would change and writes nothing", () => {
    setUp();
    const before = movements();
    const r = csv.importCsv(withStock("Item A,,Size,S,10.00,9"), { dryRun: true });
    expect(r).toMatchObject({ dryRun: true, stockChanged: 1, nothingWritten: true });
    expect(movements()).toBe(before);
    expect(levels("Item A")).toEqual({ S: 5, M: 0, L: 3 });
  });
  it("reads a decimal comma in a semicolon file, and fractional stock", () => {
    setUp();
    const r = csv.importCsv(`item;track_stock;option1_name;option1_value;price;version_stock\nItem A;;Size;S;10,00;2,5`);
    expect(r.issues).toEqual([]);
    expect(levels("Item A").S).toBe(2.5);
  });
  it("refuses, in the row, a level that is not a number, is negative, or is for an item with no versions or no per-version stock", () => {
    setUp();
    csv.importCsv([HEAD, "Item B,yes,,,5.00", "Item C,yes,Size,S,1.00", "Item C,,Size,M,2.00"].join("\n"));
    const r = csv.importCsv(withStock(
      "Item A,,Size,S,10.00,abc", "Item A,,Size,M,12.00,-1", "Item B,,,,5.00,3", "Item C,,Size,S,1.00,3", "Item A,,Size,L,14.00,1e3",
    ), { onError: "skip" });
    expect(r.rows.map((x) => x.action)).toEqual(["error", "error", "error", "error", "error"]);
    expect(r.issues.map((i) => [i.row, i.column])).toEqual([[2, "version_stock"], [3, "version_stock"], [4, "version_stock"], [5, "version_stock"], [6, "version_stock"]]);
    expect(r.issues[3]!.message).toMatch(/does not keep stock per version yet/);
    expect(r.issues[2]!.message).toMatch(/has none/);
    expect(levels("Item A")).toEqual({ S: 5, M: 0, L: 3 });
    expect(r.stockChanged).toBe(0);
  });
  it("one bad row stops the whole file by default: none of the good rows' stock is set either", () => {
    setUp();
    const before = movements();
    const r = csv.importCsv(withStock("Item A,,Size,S,10.00,9", "Item A,,Size,M,12.00,oops"));
    expect(r.failed).toBe(1);
    expect(r.nothingWritten).toBe(true);
    expect(movements()).toBe(before);
    expect(levels("Item A")).toEqual({ S: 5, M: 0, L: 3 });
  });
  it("a new version of a per-version item can be given its first stock in the same file", () => {
    setUp();
    const r = csv.importCsv(withStock("Item A,,Size,XL,16.00,6"));
    expect(r.issues).toEqual([]);
    expect(r).toMatchObject({ variantsCreated: 1, stockChanged: 1 });
    expect(levels("Item A").XL).toBe(6);
  });
  it("a file without the column behaves exactly as before: stock is never touched", () => {
    setUp();
    const before = movements();
    csv.importCsv([HEAD, "Item A,,Size,S,11.00"].join("\n"));
    expect(movements()).toBe(before);
    expect(levels("Item A")).toEqual({ S: 5, M: 0, L: 3 });
  });
});

describe("catalogue CSV: undoing an import that set version stock", () => {
  it("puts the stock back with reversing adjustments, and the catalogue back", () => {
    const id = setUp();
    csv.importCsv(withStock("Item A,,Size,S,11.00,9", "Item A,,Size,M,12.00,4"));
    expect(levels("Item A")).toEqual({ S: 9, M: 4, L: 3 });
    const u = csv.undoLast();
    expect(u).toMatchObject({ stockRestored: 2 });
    expect(levels("Item A")).toEqual({ S: 5, M: 0, L: 3 });
    expect(stock.get(id).total).toBe(8);
    expect(db.prepare("SELECT price_minor FROM variants WHERE id = ?").pluck().get(vid("Item A", "S"))).toBe(1_000);
  });
  it("an import that changed only stock can be undone too", () => {
    setUp();
    csv.importCsv(withStock("Item A,,Size,L,14.00,10"));
    expect(csv.lastBatch()).toBeDefined();
    csv.undoLast();
    expect(levels("Item A").L).toBe(3);
  });
  it("is refused, with the reason, once that version's stock has moved again, and nothing is changed", () => {
    const id = setUp();
    csv.importCsv(withStock("Item A,,Size,S,10.00,9"));
    inventory.adjust(id, -1, "waste", undefined, undefined, vid("Item A", "S"));
    expect(() => csv.undoLast()).toThrow(/stock of Item A \(.*S\) has changed since the import/);
    expect(levels("Item A")).toEqual({ S: 8, M: 0, L: 3 });
    expect(csv.lastBatch()).toBeDefined();
  });
  it("moves on another version do not block it", () => {
    const id = setUp();
    csv.importCsv(withStock("Item A,,Size,S,10.00,9"));
    inventory.adjust(id, 2, "count", undefined, undefined, vid("Item A", "L"));
    csv.undoLast();
    expect(levels("Item A")).toEqual({ S: 5, M: 0, L: 5 });
  });
});
