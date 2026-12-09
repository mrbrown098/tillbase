// Till benchmark: checkout and item lookup with 500 items and a busy day of 1,000 sales.
// Synthetic data only ("Item 0001" and so on), real core services, throw-away database in the OS temp folder.
//
//   npm run build -w @tillbase/core && node scripts/bench-pos.mjs            (500 items, 1000 sales)
//   node scripts/bench-pos.mjs 500 1000 [ms-budget-per-checkout]              (your own sizes)
//
// Needs the Node build of better-sqlite3 (`npm run rebuild:node`). Prints a table and one JSON line.
// The exit code is 1 when the 95th percentile checkout is over the budget (default 50 ms), so it can gate a build.
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";

const root = resolve(fileURLToPath(import.meta.url), "..", "..");
const core = await import(pathToFileURL(resolve(root, "packages/core/dist/index.js")).href);
const { openDatabase, loadPosCatalog, ProductService, PurchaseService, SaleService, ShiftService, UserService, ReportService, DayCloseService, InventoryService } = core;

const ITEMS = Number(process.argv[2] ?? 500);
const SALES = Number(process.argv[3] ?? 1000);
const BUDGET = Number(process.argv[4] ?? 50);

function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }
const pad = (n) => String(n).padStart(4, "0");
const r1 = (n) => Math.round(n * 100) / 100;
const pct = (arr, p) => { const a = [...arr].sort((x, y) => x - y); return a[Math.min(a.length - 1, Math.floor(a.length * p))]; };
const stats = (arr) => ({ mean: r1(arr.reduce((s, x) => s + x, 0) / arr.length), p50: r1(pct(arr, 0.5)), p95: r1(pct(arr, 0.95)), max: r1(Math.max(...arr)) });
function timeEach(n, fn) { const out = []; for (let i = 0; i < n; i++) { const t = performance.now(); fn(i); out.push(performance.now() - t); } return out; }
const once = (fn) => { const t = performance.now(); fn(); return r1(performance.now() - t); };

const dir = mkdtempSync(join(tmpdir(), "tillbase-benchpos-"));
const file = join(dir, "bench.sqlite");
let failed = false;
try {
  const db = openDatabase(file);
  const products = new ProductService(db);
  const purchases = new PurchaseService(db);

  const ids = [];
  const barcodes = [];
  for (let i = 1; i <= ITEMS; i++) {
    const tracked = i % 3 !== 0; // two thirds keep stock
    const p = products.create({ name: `Item ${pad(i)}`, priceMinor: 300 + (i % 50) * 25, costMinor: 100 + (i % 20) * 10, barcode: String(4_000_000_000 + i), sku: `SKU-${pad(i)}`, taxRateBp: i % 2 ? 0 : 1000, trackStock: tracked, reorderLevel: tracked ? 10 : 0 });
    ids.push({ id: p.id, tracked });
    barcodes.push(p.barcode);
  }
  purchases.record({ supplier: "Supplier A", items: ids.filter((x) => x.tracked).map((x) => ({ productId: x.id, qty: 100_000, costMinor: 100_000 * 150 })) });

  const userId = new UserService(db).create({ name: "Owner A", pin: "2468", role: "owner" }).id;
  const shiftId = new ShiftService(db).open(userId, 0).id;
  const sales = new SaleService(db, "B1");
  const inventory = new InventoryService(db);
  const reports = new ReportService(db);
  const dayClose = new DayCloseService(db);

  const lookups = () => ({
    searchMs: stats(timeEach(300, (i) => products.search(`Item ${pad(1 + ((i * 37) % ITEMS))}`))),
    barcodeMs: stats(timeEach(300, () => products.findByBarcode(barcodes[Math.floor(r() * barcodes.length)]))),
  });
  const r = rng(9);

  const before = lookups();
  const catalogBefore = once(() => loadPosCatalog(db));

  // 1,000 sales, 1 to 4 lines each, paid in cash (change given), one request id each.
  const times = [];
  for (let i = 0; i < SALES; i++) {
    const n = 1 + Math.floor(r() * 4);
    const lines = [];
    for (let k = 0; k < n; k++) lines.push({ productId: ids[Math.floor(r() * ids.length)].id, qty: 1 + Math.floor(r() * 3) });
    const uniq = [...new Map(lines.map((l) => [l.productId, l])).values()];
    const t = performance.now();
    sales.checkout({ shiftId, userId, lines: uniq, payments: [{ method: "cash", amountMinor: 1_000_000 }], requestId: `bench-sale-${String(i).padStart(6, "0")}` });
    times.push(performance.now() - t);
  }
  const slice = (a, b) => stats(times.slice(a, b));
  const tenth = Math.max(1, Math.floor(SALES / 10));

  const after = lookups();
  const catalogAfter = once(() => loadPosCatalog(db));
  const today = new Date().toISOString().slice(0, 10);
  const from = `${today}T00:00:00.000Z`, to = `${today}T23:59:59.999Z`;

  const res = {
    items: ITEMS, sales: SALES, dbMB: r1(statSync(file).size / 1048576),
    checkoutAll: stats(times), checkoutFirstTenth: slice(0, tenth), checkoutLastTenth: slice(SALES - tenth),
    checkoutPerSecond: Math.round(1000 / (times.reduce((s, x) => s + x, 0) / times.length)),
    lookupBefore: before, lookupAfter: after, posCatalogMsBefore: catalogBefore, posCatalogMsAfter: catalogAfter,
    salesSummaryMs: once(() => reports.salesSummary(from, to)),
    dayCloseMs: once(() => dayClose.report(today)),
    lowStockMs: once(() => inventory.lowStock()),
    stockLevelsMs: once(() => inventory.stockLevels()),
    saleCount: db.prepare("SELECT COUNT(*) n FROM sales").get().n,
  };
  if (res.saleCount !== SALES) throw new Error(`expected ${SALES} sales, found ${res.saleCount}`);
  failed = res.checkoutAll.p95 > BUDGET;

  const row = (label, a, b) => console.log(`${label.padEnd(34)}${String(a).padStart(10)}${b === undefined ? "" : String(b).padStart(10)}`);
  console.log(`\n${ITEMS} items, ${SALES} sales in one day (ms)   mean       p95`);
  row("checkout, all sales", res.checkoutAll.mean, res.checkoutAll.p95);
  row("checkout, first tenth", res.checkoutFirstTenth.mean, res.checkoutFirstTenth.p95);
  row("checkout, last tenth", res.checkoutLastTenth.mean, res.checkoutLastTenth.p95);
  row("search by name, before sales", before.searchMs.mean, before.searchMs.p95);
  row("search by name, after sales", after.searchMs.mean, after.searchMs.p95);
  row("barcode lookup, before sales", before.barcodeMs.mean, before.barcodeMs.p95);
  row("barcode lookup, after sales", after.barcodeMs.mean, after.barcodeMs.p95);
  row("POS catalogue (one call), before", catalogBefore);
  row("POS catalogue (one call), after", catalogAfter);
  row("sales summary for the day", res.salesSummaryMs);
  row("day close report", res.dayCloseMs);
  row("low stock list", res.lowStockMs);
  row("checkouts per second (single)", res.checkoutPerSecond);
  console.log(`database ${res.dbMB} MB; budget p95 checkout ${BUDGET} ms: ${failed ? "OVER" : "ok"}`);
  console.log(JSON.stringify(res));
  db.close();
} finally {
  rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
