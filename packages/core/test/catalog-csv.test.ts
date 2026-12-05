import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it } from "vitest";
import { CatalogCsvService, CategoryService, ProductService, SaleService, ShiftService, VariantService, UserService, migrate, migrations, openDatabase, parseCsv, type CatalogCsvResult, type Db } from "../src/index.js";

const here = dirname(fileURLToPath(import.meta.url));
let db: Db;
let csv: CatalogCsvService;
let products: ProductService;
let variants: VariantService;

beforeEach(() => {
  db = openDatabase(":memory:");
  csv = new CatalogCsvService(db);
  products = new ProductService(db);
  variants = new VariantService(db);
});

const HEAD = "item,category,tax_percent,track_stock,option1_name,option1_value,option2_name,option2_value,sku,price,cost";
/** Rows are written without the track_stock cell; it is added here (not tracked, so items can be sold with no stock). */
const file = (...lines: string[]) => [HEAD, ...lines.map((l) => { const c = l.split(","); c.splice(3, 0, "no"); return c.join(","); })].join("\n");
const state = () => ({
  products: db.prepare("SELECT * FROM products ORDER BY id").all(),
  variants: db.prepare("SELECT * FROM variants ORDER BY id").all(),
  categories: db.prepare("SELECT * FROM categories ORDER BY id").all(),
  batches: db.prepare("SELECT count(*) n FROM menu_import_batches").get(),
});
const core = (r: CatalogCsvResult) => ({ ...r, dryRun: undefined, nothingWritten: undefined, batchId: undefined });

describe("catalogue CSV v2: import", () => {
  it("creates plain items, items with variants and nested categories, one row per variant", () => {
    const r = csv.importCsv(file(
      "Item A,Group A,0,,,,,A-1,10.00,4.00",
      "Item B,Group A > Group B,5,Size,S,,,B-S,12.00,5.00",
      "Item B,,,Size,M,,,B-M,14.50,6.00",
      "Item C,,,Size,S,Colour,Red,C-SR,20.00,",
    ));
    expect(r.issues).toEqual([]);
    expect(r).toMatchObject({ itemsCreated: 3, variantsCreated: 3, categoriesCreated: 2, failed: 0, nothingWritten: false });
    const b = db.prepare("SELECT id, has_variants, tax_rate_bp, category_id FROM products WHERE name = 'Item B'").get() as { id: string; has_variants: number; tax_rate_bp: number; category_id: string };
    expect(b.has_variants).toBe(1);
    expect(b.tax_rate_bp).toBe(500);
    expect(variants.list(b.id).map((v) => [v.name, v.priceMinor, v.sku])).toEqual([["M", 1450, "B-M"], ["S", 1200, "B-S"]]);
    const path = new CategoryService(db).ancestorIds(b.category_id).length;
    expect(path).toBe(2);
    expect(db.prepare("SELECT price_minor, sku FROM products WHERE name = 'Item A'").get()).toEqual({ price_minor: 1000, sku: "A-1" });
  });

  it("preview equals import: same counts, rows and issues, and a preview writes nothing", () => {
    products.create({ name: "Item B", priceMinor: 100, taxRateBp: 0 });
    const text = file(
      "Item A,Group A,0,,,,,A-1,10.00,4.00",
      "Item B,,,Size,S,,,B-S,12.00,5.00",
      "Item B,,,Size,M,,,B-M,14.00,6.00",
      "Item D,,,,,,,,,",
      "Item E,,abc,,,,,,5.00,",
    );
    const before = state();
    const preview = csv.importCsv(text, { dryRun: true, onError: "skip" });
    expect(state()).toEqual(before);
    expect(preview.nothingWritten).toBe(true);
    const real = csv.importCsv(text, { onError: "skip" });
    expect(core(real)).toEqual(core(preview));
    expect(real.failed).toBe(2);
    expect(real.nothingWritten).toBe(false);
    expect(real.batchId).toBeTruthy();
  });

  it("preview equals import when everything is fine, too", () => {
    const text = file("Item A,Group A,0,,,,,A-1,10.00,4.00", "Item B,Group A,0,Size,S,,,B-S,12.00,5.00");
    const preview = csv.importCsv(text, { dryRun: true });
    const real = csv.importCsv(text);
    expect(core(real)).toEqual(core(preview));
    expect(real.itemsCreated).toBe(2);
  });

  it("saves nothing when any row is bad (abort), and says which row and column", () => {
    const before = state();
    const r = csv.importCsv(file("Item A,,,,,,,,10.00,", "Item B,,,,,,,,ten,", "Item C,,,Size,,,,,5.00,"));
    expect(state()).toEqual(before);
    expect(r.nothingWritten).toBe(true);
    expect(r.batchId).toBeNull();
    expect(r.issues.map((i) => [i.row, i.column])).toEqual([[3, "price"], [4, "option1_value"]]);
    // The same bad file is reported the same way by a preview.
    expect(core(csv.importCsv(file("Item A,,,,,,,,10.00,", "Item B,,,,,,,,ten,", "Item C,,,Size,,,,,5.00,"), { dryRun: true }))).toEqual(core(r));
  });

  it("skip mode saves the good rows only", () => {
    const r = csv.importCsv(file("Item A,,,,,,,,10.00,", "Item B,,,,,,,,oops,"), { onError: "skip" });
    expect(r.itemsCreated).toBe(1);
    expect(r.failed).toBe(1);
    expect(db.prepare("SELECT count(*) n FROM products WHERE name IN ('Item A','Item B')").get()).toEqual({ n: 1 });
  });

  it("a failed row leaves nothing behind (no half-made item or category)", () => {
    const r = csv.importCsv(file("Item A,Group X,0,Size,S,,,A-1,10.00,", "Item B,Group Y,0,Size,S,,,A-1,10.00,"), { onError: "skip" });
    expect(r.rows.map((x) => x.action)).toEqual(["create", "error"]);
    expect(db.prepare("SELECT name FROM categories ORDER BY name").all()).toEqual([{ name: "Group X" }]);
    expect(db.prepare("SELECT count(*) n FROM products WHERE name = 'Item B'").get()).toEqual({ n: 0 });
  });

  it("updates existing items and variants by name and axes; blank cells keep the current value", () => {
    csv.importCsv(file("Item B,,,Size,S,,,B-S,12.00,5.00", "Item B,,,Size,M,,,B-M,14.00,6.00"));
    const r = csv.importCsv(file("item b,,,SIZE,s,,,,15.00,", "Item B,,,Size,M,,,,,"));
    expect(r).toMatchObject({ variantsUpdated: 1, unchanged: 1, variantsCreated: 0, itemsCreated: 0 });
    const id = (db.prepare("SELECT id FROM products WHERE name = 'Item B'").get() as { id: string }).id;
    expect(variants.list(id).map((v) => [v.name, v.priceMinor, v.costMinor, v.sku])).toEqual([["M", 1400, 600, "B-M"], ["S", 1500, 500, "B-S"]]);
  });

  it("can leave existing items alone", () => {
    products.create({ name: "Item A", priceMinor: 100, taxRateBp: 0 });
    const r = csv.importCsv(file("Item A,,,,,,,,999.00,"), { updateExisting: false });
    expect(r.skipped).toBe(1);
    expect(db.prepare("SELECT price_minor FROM products WHERE name = 'Item A'").get()).toEqual({ price_minor: 100 });
  });

  it("rejects a clash between rows of the same item, mixed kinds, duplicate variants and used codes", () => {
    const r = csv.importCsv(file(
      "Item B,Group A,0,Size,S,,,B-S,1.00,",
      "Item B,Group Z,0,Size,M,,,B-M,1.00,",
      "Item B,,,,,,,,1.00,",
      "Item B,,,Size,S,,,B-X,1.00,",
      "Item B,,,Size,L,,,B-X,1.00,",
    ), { onError: "skip" });
    expect(r.rows.map((x) => x.action)).toEqual(["create", "error", "error", "update", "error"]);
    expect(r.issues.map((i) => i.row)).toEqual([3, 4, 6]);
  });

  it("refuses a file with no item or price column, or a repeated column", () => {
    expect(csv.importCsv("name,sku\nItem A,1").issues[0]!.message).toMatch(/price/);
    expect(csv.importCsv("item,price,price\nItem A,1,2").issues.some((i) => /second/.test(i.message))).toBe(true);
    expect(csv.importCsv("").issues[0]!.message).toMatch(/empty/);
  });

  it("reads semicolon files with decimal commas", () => {
    const r = csv.importCsv("item;price\nItem A;12,50");
    expect(r.itemsCreated).toBe(1);
    expect(db.prepare("SELECT price_minor FROM products WHERE name = 'Item A'").get()).toEqual({ price_minor: 1250 });
  });

  it("rolls the whole import back if saving the record fails", () => {
    db.exec("DROP TABLE menu_import_changes");
    expect(() => csv.importCsv(file("Item A,,,,,,,,1.00,"))).toThrow();
    expect(db.prepare("SELECT count(*) n FROM products WHERE name = 'Item A'").get()).toEqual({ n: 0 });
  });
});

describe("catalogue CSV v2: export", () => {
  it("round-trips: exporting and importing the result changes nothing", () => {
    csv.importCsv(file("Item A,Group A,0,,,,,A-1,10.00,4.00", "Item B,Group A > Group B,5,Size,S,Colour,Red,B-S,12.00,5.00", "Item B,,,Size,M,Colour,Red,B-M,14.00,6.00"));
    const out = csv.exportCsv();
    const grid = parseCsv(out);
    expect(grid[0]).toContain("option2_value");
    expect(grid.length).toBe(4);
    const before = state();
    const r = csv.importCsv(out);
    expect(r).toMatchObject({ itemsCreated: 0, variantsCreated: 0, failed: 0, itemsUpdated: 0, variantsUpdated: 0, unchanged: 3 });
    expect(state().products.length).toBe(before.products.length);
    expect(r.batchId).toBeNull();
  });

  it("the template is a valid file that imports", () => {
    const r = csv.importCsv(csv.templateCsv(), { dryRun: true });
    expect(r.issues).toEqual([]);
    expect(r.itemsCreated).toBe(2);
  });
});

describe("catalogue CSV v2: undo", () => {
  it("removes what the import created and restores what it changed", () => {
    products.create({ name: "Item A", priceMinor: 100, taxRateBp: 0 });
    const before = db.prepare("SELECT * FROM products WHERE name = 'Item A'").get();
    csv.importCsv(file("Item A,Group A,0,,,,,,555.00,", "Item B,Group A,0,Size,S,,,B-S,12.00,"));
    expect(csv.lastBatch()).toBeDefined();
    const u = csv.undoLast();
    expect(u).toMatchObject({ removed: 3, restored: 1, kept: 0 });
    const a = db.prepare("SELECT * FROM products WHERE name = 'Item A'").get() as Record<string, unknown>;
    expect({ ...a, updated_at: 0 }).toEqual({ ...(before as Record<string, unknown>), updated_at: 0 });
    expect(db.prepare("SELECT count(*) n FROM products WHERE name = 'Item B'").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT count(*) n FROM variants").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT count(*) n FROM categories WHERE name = 'Group A'").get()).toEqual({ n: 0 });
    expect(csv.lastBatch()).toBeUndefined();
    expect(() => csv.undoLast()).toThrow(/no import to undo/);
  });

  it("only the last import can be undone, one after the other", () => {
    csv.importCsv(file("Item A,,,,,,,,1.00,"));
    csv.importCsv(file("Item B,,,,,,,,2.00,"));
    csv.undoLast();
    expect(db.prepare("SELECT name FROM products WHERE name LIKE 'Item%'").all()).toEqual([{ name: "Item A" }]);
    csv.undoLast();
    expect(db.prepare("SELECT count(*) n FROM products WHERE name LIKE 'Item%'").get()).toEqual({ n: 0 });
  });

  it("is refused, and changes nothing, when a created variant was sold or an item was edited since", () => {
    csv.importCsv(file("Item A,,,,,,,,1.00,", "Item B,,,Size,S,,,,2.00,"));
    const b = db.prepare("SELECT id FROM products WHERE name = 'Item B'").get() as { id: string };
    const v = variants.list(b.id)[0]!;
    const a = db.prepare("SELECT id FROM products WHERE name = 'Item A'").get() as { id: string };
    products.update(a.id, { priceMinor: 999 });
    const before = state();
    expect(() => csv.undoLast()).toThrow(/can no longer be undone.*Item "Item A"/);
    expect(state()).toEqual(before);
    products.update(a.id, { priceMinor: 100 });
    // The change was reverted by hand, but updated_at moved: still the same content, so undo may go ahead.
    const userId = new UserService(db).create({ name: "Owner A", pin: "2468", role: "owner" }).id;
    const shiftId = new ShiftService(db).open(userId, 0).id;
    const sale = new SaleService(db, "T").checkout({ userId, shiftId, lines: [{ productId: b.id, variantId: v.id, qty: 1 }], payments: [{ method: "cash", amountMinor: 200 }] });
    expect(sale.totalMinor).toBe(200);
    expect(() => csv.undoLast()).toThrow(/has been used since/);
  });

  it("keeps a created category that something else uses now", () => {
    csv.importCsv(file("Item A,Group A,0,,,,,,1.00,"));
    const g = db.prepare("SELECT id FROM categories WHERE name = 'Group A'").get() as { id: string };
    db.prepare("INSERT INTO products (id, kind, name, unit, category_id, price_minor, cost_minor, avg_cost, tax_rate_bp, track_stock, reorder_level, active, created_at, updated_at, is_system) VALUES ('x','product','Item Z','pcs',?,1,0,0,0,0,0,1,'t','t',0)").run(g.id);
    const u = csv.undoLast();
    expect(u.kept).toBe(1);
    expect(db.prepare("SELECT count(*) n FROM categories WHERE id = ?").get(g.id)).toEqual({ n: 1 });
  });

  it("a preview and an import that was refused leave no batch to undo", () => {
    csv.importCsv(file("Item A,,,,,,,,1.00,"), { dryRun: true });
    csv.importCsv(file("Item A,,,,,,,,bad,"));
    expect(csv.lastBatch()).toBeUndefined();
  });
});

describe("migration v15 on a version 12 database", () => {
  it("adds the import tables and leaves sales, refunds and the audit trail as they were", () => {
    const old = new Database(":memory:") as unknown as Db;
    old.pragma("foreign_keys = OFF");
    old.exec(readFileSync(join(here, "fixtures", "v12.sql"), "utf8"));
    old.pragma("foreign_keys = ON");
    old.pragma("user_version = 12");
    const keep = ["sales", "payments", "refunds", "audit_log", "products"].map((t) => [t, old.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()] as const);
    migrate(old);
    expect(old.pragma("user_version", { simple: true })).toBe(migrations[migrations.length - 1]!.version);
    expect(migrations.some((m) => m.version === 15)).toBe(true);
    for (const [t, rows] of keep) {
      const now = old.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all() as Record<string, unknown>[];
      expect(now.length).toBe(rows.length);
      if (t !== "products") expect(now).toEqual(rows);
    }
    expect(old.prepare("SELECT count(*) n FROM menu_import_batches").get()).toEqual({ n: 0 });
    const r = new CatalogCsvService(old).importCsv("item,price\nItem Q,1.00");
    expect(r.itemsCreated).toBe(1);
    expect(new CatalogCsvService(old).undoLast().removed).toBe(1);
  });
});
