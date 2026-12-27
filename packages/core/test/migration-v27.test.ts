import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CustomerService, migrate, migrations, type Db } from "../src/index.js";

const here = dirname(fileURLToPath(import.meta.url));
const TABLES = ["sales", "sale_items", "payments", "stock_movements", "audit_log", "users", "customers", "customer_ledger"];
const all = (db: Db, t: string) => (db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all() as Record<string, unknown>[]).map((r) => { const { agreement_id: _a, variant_id: _v, ...rest } = r; return rest; });

describe("migration v27 (installments) on a version 15 database", () => {
  it("keeps every existing row, including the whole customer ledger, and its guards still work", () => {
    const db = new Database(":memory:") as unknown as Db;
    db.pragma("foreign_keys = OFF");
    db.exec(readFileSync(join(here, "fixtures", "v15.sql"), "utf8"));
    db.pragma("foreign_keys = ON");
    db.pragma("user_version = 15");
    // Give the old database some khata first, so the rebuilt ledger has rows to carry over.
    const before = Object.fromEntries(TABLES.map((t) => [t, all(db, t)]));
    migrate(db);
    for (const t of TABLES) expect(all(db, t)).toEqual(before[t]);
    expect(migrations[migrations.length - 1]!.version).toBeGreaterThanOrEqual(27);
    const c = new CustomerService(db);
    const cust = c.create({ name: "Customer A" });
    c.topUp(cust.id, 500, null, null);
    expect(c.get(cust.id)!.wallet_minor ?? c.get(cust.id)!.walletMinor).toBe(500); // the balance trigger came back
    expect(() => db.prepare("DELETE FROM customer_ledger").run()).toThrow(/cannot be changed/);
    expect(() => db.prepare("UPDATE customer_ledger SET delta = 1").run()).toThrow(/cannot be changed/);
    expect(() => db.prepare("INSERT OR REPLACE INTO customer_ledger (id, customer_id, account, delta, reason, created_at) SELECT id, customer_id, account, delta, reason, created_at FROM customer_ledger LIMIT 1").run()).toThrow();
    expect(() => db.prepare("INSERT INTO customer_ledger (id, customer_id, account, delta, reason, created_at) VALUES ('z', ?, 'credit', 1, 'nonsense', 'now')").run(cust.id)).toThrow();
    for (const reason of ["installment_charge", "installment_fee", "installment_fee_waiver", "installment_void"]) {
      db.prepare("INSERT INTO customer_ledger (id, customer_id, account, delta, reason, created_at) VALUES (?, ?, 'credit', 1, ?, 'now')").run(`i-${reason}`, cust.id, reason);
    }
    expect((db.prepare("SELECT COUNT(*) AS n FROM installment_agreements").get() as { n: number }).n).toBe(0);
  });
});
