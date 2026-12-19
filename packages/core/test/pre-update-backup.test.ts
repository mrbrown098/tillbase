import Database from "better-sqlite3";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BackupManager, lastRunVersion, listBackups, markVersion, migrations, openDatabase, prepareForUpdate, preUpdateNamePattern, writeBackupConfig, type Db } from "../src/index.js";

const here = dirname(fileURLToPath(import.meta.url));
const LATEST = migrations[migrations.length - 1]!.version;
let root: string;
let dbPath: string;
let backupsDir: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "tillbase-preupdate-"));
  mkdirSync(join(root, "shop"));
  dbPath = join(root, "shop", "tillbase.sqlite");
  backupsDir = join(root, "shop", "backups");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** A shop's data file as an older Tillbase left it (version 15), with real rows in it. */
function oldShop(): void {
  const db = new Database(dbPath);
  db.pragma("foreign_keys = OFF");
  db.exec(readFileSync(join(here, "fixtures", "v15.sql"), "utf8"));
  db.pragma("user_version = 15");
  db.close();
}
const TABLES = ["sales", "sale_items", "payments", "users", "products", "audit_log", "shifts"];
const rows = (db: Db, t: string) => db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all();
const snapshot = (db: Db) => Object.fromEntries(TABLES.map((t) => [t, rows(db, t)]));
const schemaOf = (file: string) => { const d = new Database(file); try { return d.pragma("user_version", { simple: true }) as number; } finally { d.close(); } };
const when = (s: string) => () => new Date(s);

describe("the safety copy before an update", () => {
  it("is made before the data is upgraded: old rows, old version, live data untouched, named and checked", async () => {
    oldShop();
    const liveBefore = new Database(dbPath);
    const expected = snapshot(liveBefore as unknown as Db);
    liveBefore.close();
    const r = await prepareForUpdate({ dbPath, appVersion: "0.7.0", now: when("2026-12-19T00:45:00") });
    expect(r.status).toBe("made");
    if (r.status !== "made") return;
    expect(r.name).toBe("tillbase-before-update-data15_to_0.7.0-20261219-004500.sqlite");
    expect(preUpdateNamePattern.test(r.name)).toBe(true);
    expect(r.file).toBe(join(backupsDir, r.name));
    expect(schemaOf(r.file)).toBe(15);
    expect(schemaOf(dbPath)).toBe(15); // the live file was not upgraded by making the copy
    const copy = new Database(r.file) as unknown as Db;
    expect(snapshot(copy)).toEqual(expected);
    expect(copy.pragma("integrity_check", { simple: true })).toBe("ok");
    copy.close();
    expect(readdirSync(backupsDir).some((f) => f.endsWith(".partial"))).toBe(false);
  });

  it("can be restored after the upgrade, with the usual restore, and the old data then upgrades again cleanly", async () => {
    oldShop();
    const r = await prepareForUpdate({ dbPath, appVersion: "0.7.0", now: when("2026-12-19T00:45:00") });
    if (r.status !== "made") throw new Error("expected a copy");
    // The new version opens the data: upgraded, and the shop carries on (a new item the copy does not have).
    let db = openDatabase(dbPath);
    markVersion(dbPath, "0.7.0");
    expect(db.pragma("user_version", { simple: true })).toBe(LATEST);
    const itemsBefore = (db.prepare("SELECT COUNT(*) FROM products").pluck().get() as number);
    db.prepare("INSERT INTO products (id, name, price_minor, created_at, updated_at) VALUES ('new1', 'Item Z', 100, 't', 't')").run();
    expect(db.prepare("SELECT COUNT(*) FROM products").pluck().get()).toBe(itemsBefore + 1);

    // The owner restores the safety copy from the backup list.
    const manager = new BackupManager(db, { dbPath });
    expect(listBackups(backupsDir).map((b) => b.name)).toEqual([r.name]);
    const res = manager.restore(r.name, "computer", () => db.close());
    expect(res.schemaVersion).toBe(15);
    expect(existsSync(res.previousCopy)).toBe(true); // what was live a moment ago is kept too

    // After the restart: the old data is there, and it upgrades again without trouble.
    db = openDatabase(dbPath);
    expect(db.pragma("user_version", { simple: true })).toBe(LATEST);
    expect(db.prepare("SELECT COUNT(*) FROM products").pluck().get()).toBe(itemsBefore);
    expect(db.prepare("SELECT 1 FROM products WHERE id = 'new1'").get()).toBeUndefined();
    expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
    db.close();
  });

  it("is not made on a first start, or when nothing changes, and a new version over current data is copied once", async () => {
    expect(await prepareForUpdate({ dbPath, appVersion: "0.7.0" })).toEqual({ status: "not-needed" }); // no data yet
    openDatabase(dbPath).close();
    expect(await prepareForUpdate({ dbPath, appVersion: "0.7.0" })).toEqual({ status: "not-needed" }); // current data, never noted: nothing to protect
    markVersion(dbPath, "0.7.0");
    expect(lastRunVersion(dbPath)).toBe("0.7.0");
    expect(await prepareForUpdate({ dbPath, appVersion: "0.7.0" })).toEqual({ status: "not-needed" }); // same version again
    expect(existsSync(backupsDir)).toBe(false);
    const r = await prepareForUpdate({ dbPath, appVersion: "0.8.0", now: when("2026-12-20T09:00:00") });
    expect(r).toMatchObject({ status: "made", from: "0.7.0", to: "0.8.0", reused: false, name: "tillbase-before-update-0.7.0_to_0.8.0-20261220-090000.sqlite" });
    // A start that failed before noting the version does not make a second, later (and so less useful) copy.
    const again = await prepareForUpdate({ dbPath, appVersion: "0.8.0", now: when("2026-12-20T09:05:00") });
    expect(again).toMatchObject({ status: "made", reused: true, name: "tillbase-before-update-0.7.0_to_0.8.0-20261220-090000.sqlite" });
    expect(readdirSync(backupsDir)).toHaveLength(1);
  });

  it("keeps the newest three, never touches the daily copies, and the daily clean-up never removes it", async () => {
    openDatabase(dbPath).close();
    markVersion(dbPath, "0.1.0");
    mkdirSync(backupsDir, { recursive: true });
    writeFileSync(join(backupsDir, "tillbase-2026-12-01.sqlite"), "daily");
    let v = "0.1.0";
    for (let i = 2; i <= 6; i++) {
      const next = `0.${i}.0`;
      expect((await prepareForUpdate({ dbPath, appVersion: next, now: when(`2026-12-0${i}T10:00:00`) })).status).toBe("made");
      markVersion(dbPath, next);
      v = next;
    }
    expect(v).toBe("0.6.0");
    const names = readdirSync(backupsDir).sort();
    expect(names.filter((n) => preUpdateNamePattern.test(n))).toEqual([
      "tillbase-before-update-0.3.0_to_0.4.0-20261204-100000.sqlite",
      "tillbase-before-update-0.4.0_to_0.5.0-20261205-100000.sqlite",
      "tillbase-before-update-0.5.0_to_0.6.0-20261206-100000.sqlite",
    ]);
    expect(names).toContain("tillbase-2026-12-01.sqlite");
    // Fifteen daily copies later (keep 14), the before-update copies are still there.
    const db = openDatabase(dbPath);
    const manager = new BackupManager(db, { dbPath, keepLocal: 1 });
    await manager.backupNow();
    expect(readdirSync(backupsDir).filter((n) => preUpdateNamePattern.test(n))).toHaveLength(3);
    db.close();
  });

  it("also goes to the second backup place when the owner chose one", async () => {
    oldShop();
    const second = join(root, "usb");
    mkdirSync(second);
    writeBackupConfig(join(root, "shop"), { secondFolder: second });
    const r = await prepareForUpdate({ dbPath, appVersion: "0.7.0", now: when("2026-12-19T00:45:00") });
    expect(r.status).toBe("made");
    expect(readdirSync(second).filter((n) => preUpdateNamePattern.test(n))).toHaveLength(1);
  });

  it("says in plain words when it cannot, and leaves the data as it was", async () => {
    oldShop();
    writeFileSync(backupsDir, "a file where the folder should be");
    const r = await prepareForUpdate({ dbPath, appVersion: "0.7.0" });
    expect(r).toMatchObject({ status: "failed" });
    if (r.status === "failed") expect(r.reason).toMatch(/backup folder|copying the data|free space/);
    expect(schemaOf(dbPath)).toBe(15);
    expect(lastRunVersion(dbPath)).toBeNull();
  });

  it("is not mistaken for other files: only its own names are listed and restorable, and a made-up name is refused", async () => {
    oldShop();
    const r = await prepareForUpdate({ dbPath, appVersion: "0.7.0" });
    if (r.status !== "made") throw new Error("expected a copy");
    writeFileSync(join(backupsDir, "tillbase-before-update-x.sqlite"), "junk");
    writeFileSync(join(backupsDir, "notes.sqlite"), "junk");
    expect(listBackups(backupsDir).map((b) => b.name)).toEqual([r.name]);
    const db = openDatabase(join(root, "other.sqlite"));
    const manager = new BackupManager(db, { dbPath });
    expect(() => manager.restore("tillbase-before-update-x.sqlite", "computer", () => undefined)).toThrow(/not one of Tillbase's backup files/);
    expect(() => manager.restore("../../etc/passwd", "computer", () => undefined)).toThrow(/not one of Tillbase's backup files/);
    db.close();
  });
});
