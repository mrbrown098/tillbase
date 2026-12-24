import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PrintRouting, PrinterConfigService, migrate, migrations, type Db } from "../src/index.js";

const here = dirname(fileURLToPath(import.meta.url));
const TABLES = ["sales", "sale_items", "payments", "refunds", "refund_items", "stock_movements", "audit_log", "shifts", "users", "option_groups", "settings"];
const all = (db: Db, t: string) => (db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all() as Record<string, unknown>[]).map((r) => { if (t === "stock_movements") { const { variant_id: _v, ...rest } = r; return rest; } return r; });

describe("migration v25 (printers and print routes) on a version 15 database", () => {
  it("keeps every existing row; with a printer set in the settings, prints exactly where it did", () => {
    const db = new Database(":memory:") as unknown as Db;
    db.pragma("foreign_keys = OFF");
    db.exec(readFileSync(join(here, "fixtures", "v15.sql"), "utf8"));
    db.pragma("foreign_keys = ON");
    db.pragma("user_version = 15");
    db.prepare("INSERT INTO settings (key, value) VALUES ('printer.host', '192.168.1.50') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
    const before = Object.fromEntries(TABLES.map((t) => [t, all(db, t)]));
    migrate(db);
    for (const t of TABLES) expect(all(db, t)).toEqual(before[t]);
    expect(db.prepare("SELECT (SELECT COUNT(*) FROM printers) AS p, (SELECT COUNT(*) FROM print_routes) AS r").get()).toEqual({ p: 0, r: 0 });
    const routing = new PrintRouting(db);
    for (const kind of ["receipt", "kitchen", "report"] as const) expect(routing.resolve(kind)).toMatchObject({ host: "192.168.1.50", port: 9100, isDefault: true });
    expect(new PrinterConfigService(db).get().host).toBe("192.168.1.50");
    expect(migrations[migrations.length - 1]!.version).toBeGreaterThanOrEqual(25);
  });
});
