// Catalogue benchmark: how the catalogue behaves with 1,000, 5,000 and 20,000 items that have variants.
// Everything is synthetic ("Item 00001", sizes S/M/L, colours C1/C2) and goes through the real core services
// on a throw-away database file in the OS temp folder.
//
//   npm run build -w @tillbase/core && node scripts/bench-catalog.mjs            (1000 5000 20000)
//   node scripts/bench-catalog.mjs 1000 5000                                        (your own sizes)
//
// Needs the Node build of better-sqlite3 (`npm run rebuild:node`). Prints a table and a JSON line per size.
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";

const root = resolve(fileURLToPath(import.meta.url), "..", "..");
const core = await import(pathToFileURL(resolve(root, "packages/core/dist/index.js")).href);
const {
  openDatabase, CatalogCsvService, loadPosCatalog, PriceToolsService, ProductService, SaleService, ShiftService, UserService, loadQuoteContext, quote,
} = core;

const sizes = process.argv.slice(2).map(Number).filter((n) => n > 0);
if (sizes.length === 0) sizes.push(1_000, 5_000, 20_000);

/** Deterministic pseudo-random numbers, so two runs build the same catalogue. */
function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}
const pad = (n) => String(n).padStart(5, "0");

/** About a third of the items are plain, the rest have 2 to 6 variants (one axis, or size x colour). */
function buildCsv(items) {
  const r = rng(7);
  const lines = ["item,category,tax_percent,track_stock,option1_name,option1_value,option2_name,option2_value,sku,barcode,price,cost"];
  let rows = 0;
  for (let i = 1; i <= items; i++) {
    const cat = `Group ${(i % 40) + 1} > Subgroup ${(i % 40) + 1}-${(i % 7) + 1}`;
    const name = `Item ${pad(i)}`;
    const roll = r();
    if (roll < 0.33) {
      lines.push(`${name},${cat},0,no,,,,,SKU-${pad(i)},${2_000_000_000 + i},${(5 + (i % 90)).toFixed(2)},${(2 + (i % 40)).toFixed(2)}`);
      rows++;
    } else if (roll < 0.75) {
      for (const [k, size] of ["S", "M", "L"].entries()) {
        lines.push(`${name},${cat},0,no,Size,${size},,,SKU-${pad(i)}-${size},${3_000_000_000 + i * 10 + k},${(5 + (i % 90) + k * 2).toFixed(2)},${(2 + (i % 40)).toFixed(2)}`);
        rows++;
      }
    } else {
      for (const size of ["S", "M", "L"]) for (const colour of ["C1", "C2"]) {
        lines.push(`${name},${cat},0,no,Size,${size},Colour,${colour},SKU-${pad(i)}-${size}${colour},,${(8 + (i % 90)).toFixed(2)},${(3 + (i % 40)).toFixed(2)}`);
        rows++;
      }
    }
  }
  return { text: lines.join("\n"), rows };
}

const ms = (t) => Math.round(t * 10) / 10;
function time(fn) {
  const t = performance.now();
  const value = fn();
  return { ms: performance.now() - t, value };
}
function perCall(n, fn) {
  const t = performance.now();
  for (let i = 0; i < n; i++) fn(i);
  return (performance.now() - t) / n;
}

const out = [];
for (const items of sizes) {
  const dir = mkdtempSync(join(tmpdir(), "tillbase-bench-"));
  const file = join(dir, "bench.sqlite");
  try {
    const db = openDatabase(file);
    const csv = new CatalogCsvService(db);
    const { text, rows } = buildCsv(items);
    const res = { items, csvRows: rows, csvKB: Math.round(text.length / 1024) };

    const preview = time(() => csv.importCsv(text, { dryRun: true }));
    if (preview.value.failed) throw new Error(`preview failed: ${JSON.stringify(preview.value.issues.slice(0, 3))}`);
    res.previewMs = ms(preview.ms);
    const imp = time(() => csv.importCsv(text));
    if (imp.value.failed || imp.value.nothingWritten) throw new Error("import failed");
    res.importMs = ms(imp.ms);
    res.variants = db.prepare("SELECT COUNT(*) n FROM variants").get().n;
    res.dbMB = Math.round((statSync(file).size / 1048576) * 10) / 10;
    res.reimportUnchangedMs = ms(time(() => csv.importCsv(text)).ms);
    res.exportMs = ms(time(() => csv.exportCsv()).ms);

    const ids = db.prepare("SELECT id FROM products WHERE kind = 'product' ORDER BY id").pluck().all();
    const r = rng(11);
    const pick = () => ids[Math.floor(r() * ids.length)];
    const products = new ProductService(db);
    res.listAllMs = ms(time(() => products.list()).ms);
    res.posCatalogMs = ms(time(() => loadPosCatalog(db)).ms);
    res.searchMs = ms(perCall(200, (i) => products.search(`Item ${pad(1 + ((i * 37) % items))}`)));
    res.barcodeMs = ms(perCall(200, () => products.findByBarcode(String(3_000_000_000 + (1 + Math.floor(r() * items)) * 10))));
    res.quoteMs = ms(perCall(500, () => {
      const id = pick();
      const ctx = loadQuoteContext(db, id);
      const v = ctx.variants?.find((x) => x.active !== false);
      quote(ctx, v ? { variantId: v.id, qty: 1 } : { qty: 1 });
    }));

    const userId = new UserService(db).create({ name: "Owner A", pin: "2468", role: "owner" }).id;
    const shiftId = new ShiftService(db).open(userId, 0).id;
    const sales = new SaleService(db, "B1");
    const sellable = db.prepare("SELECT p.id pid, (SELECT v.id FROM variants v WHERE v.product_id = p.id AND v.active = 1 ORDER BY v.rowid LIMIT 1) vid FROM products p WHERE p.kind = 'product' LIMIT 400").all();
    res.checkoutMs = ms(perCall(200, (i) => {
      const a = sellable[i], b = sellable[i + 200];
      sales.checkout({ shiftId, userId, lines: [{ productId: a.pid, variantId: a.vid ?? undefined, qty: 1 }, { productId: b.pid, variantId: b.vid ?? undefined, qty: 2 }], payments: [{ method: "cash", amountMinor: 10_000_000 }] });
    }));

    const tools = new PriceToolsService(db);
    const bulk = { productIds: ids, change: { mode: "percent", basisPoints: 500 }, roundTo: 5 };
    res.bulkPricePreviewMs = ms(time(() => tools.previewBulk(bulk)).ms);
    res.bulkPriceApplyMs = ms(time(() => tools.applyBulk(bulk)).ms);
    res.migrate = undefined;
    delete res.migrate;
    out.push(res);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const rowsOut = [
  ["catalogue items", "items"], ["variants", "variants"], ["csv rows", "csvRows"], ["csv size (KB)", "csvKB"], ["database (MB)", "dbMB"],
  ["csv preview (ms)", "previewMs"], ["csv import (ms)", "importMs"], ["csv re-import, no change (ms)", "reimportUnchangedMs"], ["csv export (ms)", "exportMs"],
  ["list all items (ms)", "listAllMs"], ["POS catalogue, one call (ms)", "posCatalogMs"], ["search by name (ms/call)", "searchMs"], ["barcode lookup (ms/call)", "barcodeMs"],
  ["quote one line (ms/call)", "quoteMs"], ["checkout 2 lines (ms/sale)", "checkoutMs"], ["bulk price +5% preview (ms)", "bulkPricePreviewMs"], ["bulk price +5% apply (ms)", "bulkPriceApplyMs"],
];
const w = Math.max(...rowsOut.map(([l]) => l.length));
console.log(`\n${"".padEnd(w)}  ${out.map((o) => String(o.items).padStart(10)).join("")}`);
for (const [label, key] of rowsOut) console.log(`${label.padEnd(w)}  ${out.map((o) => String(o[key]).padStart(10)).join("")}`);
for (const o of out) console.log(JSON.stringify(o));
