// Go-live rehearsal: runs a whole fast-food day on a throw-away copy of the demo shop and checks every total.
// It never touches a real shop database: everything happens in a new folder under the system temp folder, removed at the end.
//
//   npm run build -w @tillbase/core
//   node scripts/go-live-rehearsal.mjs                 prints the checks and one JSON line; exit code 1 if any check fails
//   node scripts/go-live-rehearsal.mjs --keep          keep the folder, to look at the database afterwards
//   node scripts/go-live-rehearsal.mjs --sales 300     a bigger day (default 120 ordinary sales on top of the planned ones)
//
// The day: the demo seed (menu, sized drinks that keep stock per size, add-ons, deals, an open shift and a first morning of sales), then
// ordinary sales paid in cash with change, by card and split; sized-drink sales; deals with chosen parts; add-ons; a refund with the
// stock back; a void; the day close; closing the drawer; a backup (this computer and a second place); a restore from the second place;
// and every figure compared again after the restore.
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";

const here = resolve(fileURLToPath(import.meta.url), "..");
const { seedFastFood } = await import(pathToFileURL(resolve(here, "seed-demo-fastfood.mjs")).href);

class Rollback extends Error { constructor(total) { super("rollback"); this.total = total; } }
const rng = (seed) => { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); };

/** Runs the rehearsal in `dir`. `core` is the core package (built, or its source). Returns { checks, figures, failed }. */
export async function rehearse(core, { dir, sales: extraSales = 120, log = () => {} }) {
  const { openDatabase, SaleService, ShiftService, RefundService, DayCloseService, BackupManager, BundleService, VariantStockService, InventoryService, PurchaseService, dates } = core;
  const checks = [];
  const check = (name, ok, detail = "") => { checks.push({ name, ok: !!ok, detail: String(detail) }); if (!ok) log(`FAIL ${name} ${detail}`); };
  const started = performance.now();
  mkdirSync(dir, { recursive: true });
  const dataDir = join(dir, "shop"); // the shop's own folder; the second backup place must be somewhere else
  mkdirSync(dataDir, { recursive: true });
  const dbPath = join(dataDir, "tillbase.sqlite");
  let db = openDatabase(dbPath);
  const one = (d, sql, ...a) => d.prepare(sql).get(...a);
  const column = (d, sql, ...a) => d.prepare(sql).pluck().all(...a);
  const integrity = (d) => column(d, "PRAGMA integrity_check")[0] === "ok" && d.prepare("PRAGMA foreign_key_check").all().length === 0;

  // 1. The shop and its first morning
  const { cashierId, shiftId, itemIds } = seedFastFood(core, db);
  const date = dates.localDate(new Date());
  const salesSvc = new SaleService(db, "G1");
  const shifts = new ShiftService(db);
  const stockOf = (id) => new InventoryService(db).stockOf(id);
  const idOf = (name) => one(db, "SELECT id FROM products WHERE name = ?", name).id;
  const plain = column(db, `SELECT id FROM products WHERE kind = 'product' AND active = 1 AND is_system = 0 AND variant_stock = 0
                            AND id NOT IN (SELECT bundle_id FROM bundle_slots) AND id NOT IN (SELECT product_id FROM variants) AND track_stock = 0`);
  const juiceVersions = db.prepare("SELECT id FROM variants WHERE product_id = ? ORDER BY name").all(itemIds.juice);
  const extras = one(db, "SELECT id FROM option_groups WHERE name = 'Extras'");
  const extraValues = db.prepare("SELECT id FROM option_values WHERE group_id = ? ORDER BY name").all(extras.id);
  const comboSlots = new BundleService(db).get(itemIds.combo).slots;
  const r = rng(7);
  const pick = (a) => a[Math.floor(r() * a.length)];
  const ctx = { shiftId, userId: cashierId };
  let n = 0;
  let refused = 0;
  const requestId = () => `rehearsal-${String(++n).padStart(5, "0")}`;

  /** A cart's exact total, found by selling it inside a transaction that is then rolled back. */
  const totalOf = (lines) => {
    try {
      db.transaction(() => { throw new Rollback(salesSvc.checkout({ ...ctx, lines, payments: [{ method: "cash", amountMinor: 10_000_000 }], requestId: requestId() }).totalMinor); })();
    } catch (e) { if (e instanceof Rollback) return e.total; throw e; }
    return -1;
  };
  const sell = (lines, how) => {
    const total = totalOf(lines);
    const half = Math.floor(total / 2);
    const payments = how === "card" ? [{ method: "card", amountMinor: total }]
      : how === "split" ? [{ method: "cash", amountMinor: half }, { method: "card", amountMinor: total - half }]
      : [{ method: "cash", amountMinor: Math.ceil(total / 500) * 500 + 500 }];
    const sale = salesSvc.checkout({ ...ctx, lines, payments, requestId: requestId() });
    if (sale.totalMinor !== total) check("a quote and the real sale give the same total", false, `${sale.receiptNo}: ${total} vs ${sale.totalMinor}`);
    return sale;
  };

  // 2. The rest of the day
  const before = one(db, "SELECT COUNT(*) n FROM sales").n;
  const how = ["cash", "cash", "card", "split"];
  for (let i = 0; i < extraSales; i++) {
    const cart = [];
    for (let j = 0, k = 1 + Math.floor(r() * 3); j < k; j++) {
      const roll = r();
      if (roll < 0.45) cart.push({ productId: pick(plain), qty: 1 + Math.floor(r() * 2) });
      else if (roll < 0.65) cart.push({ productId: itemIds.juice, variantId: pick(juiceVersions).id, qty: 1 });
      else if (roll < 0.85) cart.push({ productId: itemIds.combo, qty: 1, components: comboSlots.map((s) => ({ slotId: s.id, choiceId: pick(s.choices).id })) });
      else cart.push({ productId: itemIds.burgerA, qty: 1, options: [{ groupId: extras.id, valueId: pick(extraValues).id }] });
    }
    // two cart lines for the same item and version would be one line at a till; merge them the way the till does
    const merged = [];
    for (const l of cart) {
      const same = merged.find((m) => m.productId === l.productId && (m.variantId ?? null) === (l.variantId ?? null) && !m.components && !l.components && !m.options && !l.options);
      if (same) same.qty += l.qty; else merged.push(l);
    }
    const counts = () => `${one(db, "SELECT COUNT(*) n FROM sales").n}/${one(db, "SELECT COUNT(*) n FROM stock_movements").n}/${one(db, "SELECT COUNT(*) n FROM payments").n}`;
    const snapshot = counts();
    try { sell(merged, pick(how)); }
    catch (e) {
      // A sale the shop cannot cover is refused in full and leaves nothing behind. Any other refusal is a failure.
      if (/Not enough stock/.test(e.message) && counts() === snapshot) refused++;
      else check(`sale ${i + 1} is accepted or cleanly refused for stock`, false, `${e.message} (${snapshot} -> ${counts()})`);
    }
  }
  const booked = one(db, "SELECT COUNT(*) n FROM sales").n - before;
  check("every ordinary sale was either booked or refused for lack of stock, with nothing left behind by a refusal", booked + refused === extraSales, `${booked} booked, ${refused} refused, ${extraSales} tried`);
  check("the demo's low stock was really exercised (some sales were refused)", extraSales < 100 || refused > 0, `${refused} refused`);

  // A delivery arrives before closing (a big day can empty the shelves): bought in at a cost, it becomes sellable stock.
  const ingredients = db.prepare("SELECT id, name FROM products WHERE kind = 'ingredient'").all();
  const stockBefore = Object.fromEntries(ingredients.map((x) => [x.id, stockOf(x.id)]));
  const owedBefore = new PurchaseService(db).payables().totalMinor;
  new PurchaseService(db).record({ supplier: "Supplier A", items: ingredients.map((x) => ({ productId: x.id, qty: 40, costMinor: 40 * 100 })), paidMinor: 0, userId: cashierId });
  check("delivery: every ingredient went up by what was bought", ingredients.every((x) => Math.abs(stockOf(x.id) - (stockBefore[x.id] + 40)) < 1e-9), "");
  check("delivery: bought on account, so it shows as owed to the supplier", new PurchaseService(db).payables().totalMinor - owedBefore === ingredients.length * 4_000, `${owedBefore} -> ${new PurchaseService(db).payables().totalMinor}`);
  const fries = salesSvc.checkout({ ...ctx, lines: [{ productId: itemIds.fries, qty: 2 }], payments: [{ method: "cash", amountMinor: 2_000 }], requestId: requestId() });
  const potato = idOf("Potato");
  const potatoBefore = stockOf(potato);
  const refund = new RefundService(db).refund({ saleId: fries.id, lines: [{ saleItemId: fries.items[0].id, qty: 1 }], reason: "Rehearsal: wrong order", restock: true, method: "cash" }, { userId: cashierId, userName: "Cashier A", shiftId });
  check("refund: one of two portions is paid back, about half", refund.amountMinor > 0 && refund.amountMinor < fries.totalMinor, `${refund.amountMinor} of ${fries.totalMinor}`);
  check("refund: the ingredient comes back to stock", Math.abs(stockOf(potato) - (potatoBefore + 0.15)) < 1e-9, `${potatoBefore} to ${stockOf(potato)}`);
  const patty = idOf("Patty");
  const voidMe = sell([{ productId: itemIds.burgerB, qty: 1 }], "cash");
  const pattyBefore = stockOf(patty);
  salesSvc.voidSale(voidMe.id, "Rehearsal: customer left");
  check("void: the sale is void and its ingredients come back", salesSvc.get(voidMe.id).status === "void" && stockOf(patty) === pattyBefore + 2, `${pattyBefore} to ${stockOf(patty)}`);

  // 3. The numbers
  const dayClose = (d) => new DayCloseService(d).report(date);
  const dc = dayClose(db);
  const done = db.prepare("SELECT * FROM sales WHERE status = 'completed'").all();
  const sum = (rows, f) => rows.reduce((s, x) => s + f(x), 0);
  check("day close: billed equals the sum of the completed sales", dc.billedMinor === sum(done, (x) => x.total_minor), `${dc.billedMinor} vs ${sum(done, (x) => x.total_minor)}`);
  check("day close: sale count matches", dc.salesCount === done.length, `${dc.salesCount} vs ${done.length}`);
  check("day close: the one void is counted once", dc.voidCount === 1 && dc.voidedMinor === voidMe.totalMinor, `${dc.voidCount} / ${dc.voidedMinor}`);
  check("day close: net takings = billed - refunds", dc.netTakingsMinor === dc.billedMinor - dc.refundedMinor && dc.refundedMinor === refund.amountMinor, `${dc.netTakingsMinor}`);
  check("day close: money received by method (after refunds) equals the net takings", Object.values(dc.receivedByMethod).reduce((s, x) => s + x, 0) + dc.onAccountMinor === dc.netTakingsMinor, JSON.stringify(dc.receivedByMethod));
  const cashIn = one(db, "SELECT COALESCE(SUM(p.amount_minor), 0) a FROM payments p JOIN sales s ON s.id = p.sale_id WHERE s.status = 'completed' AND p.method = 'cash'").a;
  const changeOut = one(db, "SELECT COALESCE(SUM(change_minor), 0) c FROM sales WHERE status = 'completed'").c;
  check("drawer: cash sales = cash paid - change given, voided sales left out", shifts.summary(shiftId).cashSalesMinor === cashIn - changeOut, `${shifts.summary(shiftId).cashSalesMinor} vs ${cashIn - changeOut}`);
  check("every sale: paid - change + on account = total", column(db, "SELECT id FROM sales WHERE status = 'completed' AND paid_minor - change_minor + on_account_minor <> total_minor").length === 0, "");
  check("every sale: subtotal - discount + tax = total", column(db, "SELECT id FROM sales WHERE subtotal_minor - discount_minor + tax_minor <> total_minor").length === 0, "");
  check("every sale: its lines add up to its total", column(db, "SELECT s.id FROM sales s WHERE s.total_minor <> (SELECT SUM(total_minor) FROM sale_items WHERE sale_id = s.id) AND s.status = 'completed'").length === 0, "");
  const fractional = ["sales:total_minor", "sales:tax_minor", "sale_items:total_minor", "payments:amount_minor", "refunds:amount_minor", "cash_movements:amount_minor", "stock_movements:value_minor"]
    .filter((x) => { const [t, c] = x.split(":"); return one(db, `SELECT COUNT(*) n FROM ${t} WHERE ${c} IS NOT NULL AND typeof(${c}) <> 'integer'`).n > 0; });
  check("money is whole minor units everywhere", fractional.length === 0, fractional.join(", "));
  const sh = shifts.summary(shiftId);
  check("drawer: expected = opening + cash sales + cash in - cash out", sh.expectedCashMinor === sh.shift.openingCashMinor + sh.cashSalesMinor + sh.cashInMinor - sh.cashOutMinor, String(sh.expectedCashMinor));
  check("drawer: the day close agrees with the shift", dc.cash.expectedMinor === sh.expectedCashMinor, `${dc.cash.expectedMinor} vs ${sh.expectedCashMinor}`);
  check("drawer: the refund went out as cash (the voided sale never counted as cash in)", sh.refundCashOutMinor === refund.amountMinor, String(sh.refundCashOutMinor));

  const below = column(db, "SELECT p.name FROM products p WHERE p.track_stock = 1 AND (SELECT COALESCE(SUM(qty_delta), 0) FROM stock_movements WHERE product_id = p.id) < -0.000001");
  check("stock: nothing went below zero", below.length === 0, below.join(", "));
  const vs = new VariantStockService(db).get(itemIds.juice);
  check("stock: the sizes add up to the drink's total", Math.abs(vs.variants.reduce((s, v) => s + v.stock, 0) + vs.unassigned - vs.total) < 1e-9 && vs.total === stockOf(itemIds.juice), JSON.stringify(vs));
  check("stock: no size went negative", vs.variants.every((v) => v.stock >= 0), vs.variants.map((v) => `${v.name} ${v.stock}`).join(", "));
  check("stock: only per-size items have per-size movements", column(db, "SELECT DISTINCT p.name FROM stock_movements m JOIN products p ON p.id = m.product_id WHERE m.variant_id IS NOT NULL AND p.variant_stock = 0").length === 0, "");
  const comboLines = one(db, "SELECT COUNT(*) n FROM sale_items WHERE product_id = ?", itemIds.combo).n;
  const syrupMoves = one(db, "SELECT COUNT(*) n FROM stock_movements WHERE reason = 'sale' AND product_id = ?", idOf("Cola syrup")).n;
  check("deals: sold, and they took stock from their parts", comboLines > 0 && syrupMoves > 0, `${comboLines} deal lines, ${syrupMoves} syrup movements`);
  check("integrity: database and foreign keys are sound", integrity(db), "");

  // 4. Close the drawer
  const counted = sh.expectedCashMinor;
  const closed = shifts.close(shiftId, counted, "Rehearsal");
  check("drawer: closing with the counted cash leaves no difference", closed.shift.status === "closed" && closed.shift.varianceMinor === 0, String(closed.shift.varianceMinor));
  const dc2 = dayClose(db);
  check("day close after closing: same takings, cash counted", dc2.netTakingsMinor === dc.netTakingsMinor && dc2.cash.countedMinor === counted && dc2.cash.varianceMinor === 0, String(dc2.cash.countedMinor));

  // 5. Backup, a mistake, restore
  const figures = (d) => {
    const { generatedAt, ...rest } = dayClose(d);
    return JSON.stringify({ rest, sales: one(d, "SELECT COUNT(*) n, SUM(total_minor) t FROM sales"), moves: one(d, "SELECT COUNT(*) n, ROUND(SUM(qty_delta), 6) q FROM stock_movements"), users: one(d, "SELECT COUNT(*) n FROM users").n });
  };
  const live = figures(db);
  const second = join(dir, "second-place");
  mkdirSync(second, { recursive: true });
  const manager = new BackupManager(db, { dbPath });
  let name = "";
  try {
    const file = await manager.backupNow();
    name = file.split(/[\\/]/).pop();
    check("backup: a copy is made on this computer", existsSync(file), name);
    await manager.setSecondFolder(second);
    const st = manager.status();
    check("backup: the second place has the copy and there is no warning", st.warning === null && st.backups.some((b) => b.where === "second" && b.name === name), String(st.warning));
  } catch (e) { check("backup: made", false, e.message); }
  const version = column(db, "PRAGMA user_version")[0];

  // After the backup the shop makes a mistake (here: a late sale on a new shift); restoring from the backup must take it away.
  const lateShift = shifts.open(cashierId, 0);
  salesSvc.checkout({ shiftId: lateShift.id, userId: cashierId, lines: [{ productId: itemIds.fries, qty: 1 }], payments: [{ method: "cash", amountMinor: 1_000 }], requestId: requestId() });
  check("a sale after the backup changes the figures (so the restore is a real test)", figures(db) !== live, "");
  try {
    manager.restore(name, "second", () => db.close());
    db = openDatabase(dbPath);
    check("restore: the shop opens again after restoring from the second place", integrity(db), "");
    check("restore: every figure is exactly what it was at backup time", figures(db) === live, "");
    check("restore: the database version is unchanged", column(db, "PRAGMA user_version")[0] === version, String(version));
    check("restore: the late sale is gone", one(db, "SELECT COUNT(*) n FROM shifts WHERE status = 'open'").n === 0, "");
    const again = new SaleService(db, "G1");
    const shift2 = new ShiftService(db).open(cashierId, 1_000);
    const s = again.checkout({ shiftId: shift2.id, userId: cashierId, lines: [{ productId: itemIds.fries, qty: 1 }], payments: [{ method: "cash", amountMinor: 1_000 }], requestId: requestId() });
    check("restore: selling works straight away", s.status === "completed" && integrity(db), s.receiptNo);
  } catch (e) { check("restore: done", false, e.message); }
  try { db.close(); } catch { /* already closed */ }

  const failed = checks.filter((c) => !c.ok).length;
  return { checks, failed, figures: { date, ordinarySales: extraSales, salesTotal: done.length, billedMinor: dc.billedMinor, refundedMinor: dc.refundedMinor, voidedMinor: dc.voidedMinor, netTakingsMinor: dc.netTakingsMinor, cashExpectedMinor: counted, receivedByMethod: dc.receivedByMethod, seconds: Math.round((performance.now() - started) / 100) / 10 } };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const keep = args.includes("--keep");
  const si = args.indexOf("--sales");
  const dir = mkdtempSync(join(tmpdir(), "tillbase-rehearsal-"));
  let code = 1;
  try {
    const core = await import(pathToFileURL(resolve(here, "..", "packages/core/dist/index.js")).href);
    const r = await rehearse(core, { dir, sales: si >= 0 ? Number(args[si + 1]) : 120, log: () => {} });
    for (const c of r.checks) console.log(`${c.ok ? "PASS" : "FAIL"}  ${c.name}${c.ok || !c.detail ? "" : `  (${c.detail})`}`);
    console.log(`\n${r.checks.length - r.failed} of ${r.checks.length} checks passed in ${r.figures.seconds} s${r.failed ? `; ${r.failed} FAILED` : ""}.`);
    console.log(JSON.stringify(r.figures));
    code = r.failed ? 1 : 0;
  } catch (e) {
    console.error(`The rehearsal could not finish: ${e.stack ?? e.message}`);
  } finally {
    if (keep) console.log(`Kept: ${dir}`); else rmSync(dir, { recursive: true, force: true });
  }
  process.exit(code);
}
