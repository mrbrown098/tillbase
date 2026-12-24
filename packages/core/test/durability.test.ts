import { spawn, execFileSync } from "node:child_process";
import { closeSync, existsSync, mkdtempSync, openSync, rmSync, statSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { CustomerService, ProductService, SaleService, checkMyData, openDatabase } from "../src/index.js";

const coreDir = resolve(__dirname, "..");
const dist = join(coreDir, "dist", "index.js");
const child = join(__dirname, "fixtures", "crash-child.mjs");
let dir = "";

beforeAll(() => {
  // The child process runs the built engine. Build it if this test is run on its own.
  if (!existsSync(dist)) execFileSync(process.execPath, [join(coreDir, "..", "..", "node_modules", "typescript", "bin", "tsc"), "-p", join(coreDir, "tsconfig.json")], { stdio: "ignore" });
}, 120_000);

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
});

/** Start the child, wait until it prints `until` lines matching `pattern`, then kill it with no warning. */
function crash(mode: string, pattern: RegExp, until: number): Promise<{ lines: string[]; file: string }> {
  dir = mkdtempSync(join(tmpdir(), "tillbase-crash-"));
  const file = join(dir, "shop.db");
  return new Promise((resolveRun, reject) => {
    const p = spawn(process.execPath, [child, dist, file, mode], { stdio: ["ignore", "pipe", "pipe"] });
    const lines: string[] = [];
    let buf = "";
    let err = "";
    let killed = false;
    p.stderr.on("data", (d) => (err += d));
    p.stdout.on("data", (d) => {
      buf += d;
      const parts = buf.split("\n");
      buf = parts.pop() ?? "";
      lines.push(...parts);
      if (!killed && lines.filter((l) => pattern.test(l)).length >= until) {
        killed = true;
        p.kill("SIGKILL");
      }
    });
    p.on("exit", () => (killed ? resolveRun({ lines, file }) : reject(new Error(`child stopped early: ${err}`))));
  });
}

describe("power cut and crash", () => {
  it("opens real databases in WAL mode with synchronous=FULL", () => {
    dir = mkdtempSync(join(tmpdir(), "tillbase-pragma-"));
    const db = openDatabase(join(dir, "shop.db"));
    expect(db.pragma("journal_mode", { simple: true })).toBe("wal");
    expect(db.pragma("synchronous", { simple: true })).toBe(2); // FULL
    expect(db.pragma("foreign_keys", { simple: true })).toBe(1);
    db.close();
  });

  it("keeps every sale that was confirmed when the process is killed in the middle of selling", async () => {
    const { lines, file } = await crash("sales", /^sold \d+$/, 40);
    const confirmed = lines.filter((l) => /^sold \d+$/.test(l)).length;
    const db = openDatabase(file); // reopening replays the log, as the app does after a power cut
    expect((db.pragma("integrity_check") as { integrity_check: string }[])[0].integrity_check).toBe("ok");
    const n = (db.prepare("SELECT COUNT(*) AS n FROM sales").get() as { n: number }).n;
    expect(n).toBeGreaterThanOrEqual(confirmed);
    // never a sale without its item and its payment
    expect((db.prepare("SELECT COUNT(*) AS n FROM sales s WHERE NOT EXISTS (SELECT 1 FROM sale_items i WHERE i.sale_id = s.id) OR NOT EXISTS (SELECT 1 FROM payments p WHERE p.sale_id = s.id)").get() as { n: number }).n).toBe(0);
    expect(checkMyData(db).ok).toBe(true);
    db.close();
  }, 60_000);

  it("never shows half of a transaction that was cut off", async () => {
    const { file } = await crash("open-transaction", /^half-written$/, 1);
    const db = openDatabase(file);
    expect(db.prepare("SELECT COUNT(*) AS n FROM sales WHERE id = 'half-sale'").get()).toEqual({ n: 0 });
    expect(checkMyData(db).ok).toBe(true);
    db.close();
  }, 60_000);
});

describe("check my data", () => {
  it("says a healthy shop is healthy and changes nothing", () => {
    const db = openDatabase(":memory:");
    const p = new ProductService(db).create({ name: "Item A", priceMinor: 500, trackStock: false }).id;
    new SaleService(db, "T1").checkout({ lines: [{ productId: p, qty: 2 }], payments: [{ method: "cash", amountMinor: 1_000 }] });
    const before = db.prepare("SELECT (SELECT COUNT(*) FROM sales) AS s, (SELECT COUNT(*) FROM audit_log) AS a").get();
    const r = checkMyData(db, () => Date.parse("2026-12-21T10:00:00Z"));
    expect(r).toMatchObject({ ok: true, findings: [], summary: "Your data is healthy. Nothing to fix.", checkedAt: "2026-12-21T10:00:00.000Z" });
    expect(db.prepare("SELECT (SELECT COUNT(*) FROM sales) AS s, (SELECT COUNT(*) FROM audit_log) AS a").get()).toEqual(before);
  });

  it("finds a customer balance that disagrees with the ledger", () => {
    const db = openDatabase(":memory:");
    const c = new CustomerService(db).create({ name: "Customer A" });
    db.prepare("UPDATE customers SET points = 50 WHERE id = ?").run(c.id);
    const r = checkMyData(db);
    expect(r.ok).toBe(false);
    expect(r.findings[0]).toMatchObject({ severity: "problem", code: "customer_balance_mismatch", count: 1, examples: [c.id] });
    expect(r.summary).toMatch(/Found 1 problem/);
  });

  it("finds a sale with no items, a wrong total and payments above what was paid", () => {
    const db = openDatabase(":memory:");
    const ins = db.prepare(
      `INSERT INTO sales (id, receipt_no, status, subtotal_minor, discount_minor, tax_minor, total_minor, paid_minor, change_minor, created_at)
       VALUES (?, ?, 'completed', 1000, 0, 0, ?, 1000, 0, '2026-01-01T00:00:00.000Z')`,
    );
    ins.run("s1", "R1", 1_000); // no items
    ins.run("s2", "R2", 900); // total is wrong, but has an item
    const p = new ProductService(db).create({ name: "Item A", priceMinor: 1_000, trackStock: false }).id;
    db.prepare(`INSERT INTO sale_items (id, sale_id, product_id, name, qty, unit_price_minor, discount_minor, tax_rate_bp, tax_minor, total_minor) VALUES ('i2','s2',?,'Item A',1,1000,0,0,0,1000)`).run(p);
    db.prepare("INSERT INTO payments (id, sale_id, method, amount_minor) VALUES ('p2','s2','cash',5000)").run();
    const codes = checkMyData(db).findings.map((f) => f.code).sort();
    expect(codes).toEqual(["payments_exceed_paid", "sale_total_mismatch", "sale_without_lines"]);
  });

  it("reports negative stock as a note, not a problem", () => {
    const db = openDatabase(":memory:");
    const p = new ProductService(db).create({ name: "Item A", priceMinor: 500 }).id;
    db.prepare("INSERT INTO stock_movements (id, product_id, qty_delta, reason, created_at) VALUES ('m1', ?, -3, 'adjust', '2026-01-01T00:00:00.000Z')").run(p);
    const r = checkMyData(db);
    expect(r.ok).toBe(true);
    expect(r.findings).toMatchObject([{ severity: "note", code: "negative_stock", count: 1 }]);
    expect(r.summary).toBe("Your data is healthy. 1 thing to look at.");
  });

  it("reports a damaged file instead of crashing", () => {
    dir = mkdtempSync(join(tmpdir(), "tillbase-damage-"));
    const file = join(dir, "shop.db");
    const db = openDatabase(file);
    const p = new ProductService(db).create({ name: "Item A", priceMinor: 500, trackStock: false }).id;
    const sales = new SaleService(db, "T1");
    for (let i = 0; i < 30; i++) sales.checkout({ lines: [{ productId: p, qty: 1 }], payments: [{ method: "cash", amountMinor: 500 }] });
    db.pragma("wal_checkpoint(TRUNCATE)");
    db.close();
    // scribble over a stretch of the file, as a failing disk might
    const fd = openSync(file, "r+");
    const size = statSync(file).size;
    writeSync(fd, Buffer.alloc(size - 4096, 0xab), 0, size - 4096, 4096); // everything after the first page, which holds the table list
    closeSync(fd);
    const raw = new Database(file);
    const r = checkMyData(raw);
    raw.close();
    expect(r.ok).toBe(false);
    expect(r.findings[0]).toMatchObject({ severity: "problem", code: "file_damaged" });
    expect(r.summary).toMatch(/Found 1 problem/);
  });
});
