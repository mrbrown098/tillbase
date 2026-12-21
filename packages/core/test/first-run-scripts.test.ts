import { afterEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:net";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as core from "../src/index.js";
import { BusinessProfileService, CatalogCsvService, PrinterConfigService, UserService, openDatabase } from "../src/index.js";

// The two scripts are plain files (scripts/*.mjs); they take the core package as an argument, so they run on the source here.
const repo = resolve(fileURLToPath(import.meta.url), "..", "..", "..", "..");
const setup = (await import(/* @vite-ignore */ join(repo, "scripts", "first-run-setup.mjs"))) as {
  runSetup: (c: unknown, o: Record<string, unknown>, send?: (h: string, p: number, b: Uint8Array) => Promise<void>, sendSystem?: (n: string, b: Uint8Array) => Promise<void>) => Promise<{ steps: { name: string; ok: boolean; message: string }[]; code: number }>;
  parsePrinter: (t: string) => { host: string; port: number };
  defaultDatabasePath: (env: Record<string, string>, platform: string) => string;
  sendToPrinter: (h: string, p: number, b: Uint8Array, t?: number) => Promise<void>;
};
const menu = (await import(/* @vite-ignore */ join(repo, "scripts", "import-private-menu.mjs"))) as {
  importPrivateMenu: (c: unknown, o: Record<string, unknown>) => { code: number; lines: string[]; result: unknown };
  isInside: (f: string, d: string) => boolean;
  repoRootOf: (d: string) => string | null;
};

const dirs: string[] = [];
const servers: Server[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "tillbase-firstrun-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); for (const s of servers.splice(0)) s.close(); });

const base = (db: string) => ({ db, ownerName: "Owner A", pin: "2468", cutoff: 4, timezone: "Asia/Karachi", type: "fastfood", shop: "Shop A", printer: "", paper: 80, printerOnly: false });

describe("first-run setup script", () => {
  it("creates the owner (PIN works), the business day, the shop name and marks setup complete", async () => {
    const db = join(tmp(), "t.sqlite");
    const r = await setup.runSetup(core, base(db));
    expect(r.code).toBe(0);
    expect(r.steps.map((s) => s.name)).toEqual(["database", "owner", "business day", "printer"]);
    const d = openDatabase(db);
    const owner = new UserService(d).list().find((u) => u.name === "Owner A")!;
    expect(owner.role).toBe("owner");
    expect(new UserService(d).authenticate(owner.id, "2468").name).toBe("Owner A");
    const p = new BusinessProfileService(d).get();
    expect(p).toMatchObject({ status: "complete", type: "fastfood", dayCutoffHour: 4, timezone: "Asia/Karachi" });
    expect(new core.SettingsService(d).get().storeName).toBe("Shop A");
    d.close();
    expect(JSON.stringify(r)).not.toContain("2468"); // the PIN is never echoed
  });
  it("refuses a second run, and bad answers leave nothing behind", async () => {
    const db = join(tmp(), "t.sqlite");
    for (const bad of [{ pin: "12" }, { pin: "abcd" }, { cutoff: 9 }, { cutoff: 1.5 }, { timezone: "Mars/Base" }, { ownerName: " " }, { printer: "bad host!" }]) {
      await expect(setup.runSetup(core, { ...base(db), ...bad })).rejects.toThrow();
    }
    const d = openDatabase(db);
    expect(new UserService(d).count()).toBe(0);
    d.close();
    expect((await setup.runSetup(core, base(db))).code).toBe(0);
    await expect(setup.runSetup(core, base(db))).rejects.toThrow(/already has an owner/);
  });
  it("saves the printer and sends a test page with the shop name; a failing printer gives exit code 3 but keeps the setup", async () => {
    const db = join(tmp(), "t.sqlite");
    let sent: { host: string; port: number; bytes: Uint8Array } | null = null;
    const ok = await setup.runSetup(core, { ...base(db), printer: "192.168.1.50" }, async (host, port, bytes) => { sent = { host, port, bytes }; });
    expect(ok.code).toBe(0);
    expect(sent!.host).toBe("192.168.1.50");
    expect(sent!.port).toBe(9100);
    expect(Buffer.from(sent!.bytes).toString("latin1")).toContain("Printer test");
    expect(Buffer.from(sent!.bytes).toString("latin1")).toContain("Shop A");
    const d = openDatabase(db);
    expect(new PrinterConfigService(d).get()).toMatchObject({ host: "192.168.1.50", port: 9100, transport: "network" });
    d.close();

    const db2 = join(tmp(), "u.sqlite");
    const bad = await setup.runSetup(core, { ...base(db2), printer: "192.168.1.51:9200" }, async () => { throw new Error("The printer did not answer."); });
    expect(bad.code).toBe(3);
    expect(bad.steps.find((s) => s.name === "printer")).toMatchObject({ ok: false });
    expect(bad.steps.find((s) => s.name === "owner")).toMatchObject({ ok: true });
    const d2 = openDatabase(db2);
    expect(new UserService(d2).count()).toBe(1);
    expect(new PrinterConfigService(d2).get().port).toBe(9200);
    d2.close();
  });
  it("--printer-only tests the printer on an existing database without touching the owner", async () => {
    const db = join(tmp(), "t.sqlite");
    await setup.runSetup(core, base(db));
    let n = 0;
    const r = await setup.runSetup(core, { db, printerOnly: true, printer: "printer.local:9101", paper: 58 }, async () => { n++; });
    expect(r.code).toBe(0);
    expect(n).toBe(1);
    const d = openDatabase(db);
    expect(new UserService(d).count()).toBe(1);
    expect(new PrinterConfigService(d).get()).toMatchObject({ host: "printer.local", port: 9101 });
    d.close();
  });
  it("really sends bytes over TCP to a printer, and says what is wrong when there is none", async () => {
    const got: Buffer[] = [];
    const srv = createServer((s) => { s.on("data", (c) => got.push(c)); });
    servers.push(srv);
    await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", ok));
    const port = (srv.address() as { port: number }).port;
    await setup.sendToPrinter("127.0.0.1", port, Uint8Array.from([1, 2, 3]));
    expect(Buffer.concat(got)).toEqual(Buffer.from([1, 2, 3]));
    await new Promise((ok) => srv.close(ok));
    await expect(setup.sendToPrinter("127.0.0.1", port, Uint8Array.from([1]), 500)).rejects.toThrow(/Could not reach the printer/);
  });
  it("parses printer addresses and picks the app's data folder per system", () => {
    expect(setup.parsePrinter("192.168.1.50")).toEqual({ host: "192.168.1.50", port: 9100 });
    expect(setup.parsePrinter("printer.local:9101")).toEqual({ host: "printer.local", port: 9101 });
    for (const bad of ["", "a b", "x:0", "x:70000", "host:abc", "-bad"]) expect(() => setup.parsePrinter(bad)).toThrow();
    expect(setup.defaultDatabasePath({ APPDATA: "C:\\Users\\A\\AppData\\Roaming" }, "win32")).toMatch(/Tillbase.tillbase\.sqlite$/);
    expect(setup.defaultDatabasePath({ XDG_CONFIG_HOME: "/x" }, "linux")).toBe(join("/x", "Tillbase", "tillbase.sqlite"));
  });
});

describe("private menu import script", () => {
  const CSV = "item,category,option1_name,option1_value,price,cost\nItem A,Group A,,,5.00,2.00\nItem B,Group A,Size,S,3.00,1.00\nItem B,Group A,Size,L,4.00,1.50\n";
  it("previews without writing, then imports with --apply", () => {
    const d = tmp();
    const db = join(d, "t.sqlite");
    const csv = join(d, "menu.csv");
    writeFileSync(csv, CSV);
    const prev = menu.importPrivateMenu(core, { db, csv, apply: false });
    expect(prev.code).toBe(0);
    expect(prev.lines.join("\n")).toMatch(/preview only/);
    const x = openDatabase(db);
    expect(x.prepare("SELECT COUNT(*) n FROM products").get()).toEqual({ n: 0 });
    x.close();
    const done = menu.importPrivateMenu(core, { db, csv, apply: true });
    expect(done.code).toBe(0);
    const y = openDatabase(db);
    expect((y.prepare("SELECT name FROM products ORDER BY name").pluck().all() as string[])).toEqual(["Item A", "Item B"]);
    expect(y.prepare("SELECT COUNT(*) n FROM variants").get()).toEqual({ n: 2 });
    y.close();
  });
  it("refuses a file with error rows and writes nothing, even with --apply", () => {
    const d = tmp();
    const db = join(d, "t.sqlite");
    const csv = join(d, "bad.csv");
    writeFileSync(csv, "item,price\nItem A,abc\n");
    const r = menu.importPrivateMenu(core, { db, csv, apply: true });
    expect(r.code).toBe(2);
    expect(r.lines.join("\n")).toMatch(/Nothing was written/);
    const x = openDatabase(db);
    expect(x.prepare("SELECT COUNT(*) n FROM products").get()).toEqual({ n: 0 });
    x.close();
  });
  it("refuses a CSV inside the repository (also through a symlink-free parent path) and a missing file", () => {
    const fakeRepo = tmp();
    mkdirSync(join(fakeRepo, ".git"));
    mkdirSync(join(fakeRepo, "data"));
    const inside = join(fakeRepo, "data", "menu.csv");
    writeFileSync(inside, CSV);
    expect(menu.repoRootOf(join(fakeRepo, "data"))).toBe(realpathSync(fakeRepo));
    expect(menu.isInside(inside, fakeRepo)).toBe(true);
    const outside = join(tmp(), "menu.csv");
    writeFileSync(outside, CSV);
    expect(menu.isInside(outside, fakeRepo)).toBe(false);
    expect(() => menu.importPrivateMenu(core, { db: join(tmp(), "t.sqlite"), csv: inside, apply: true, guardDirs: [fakeRepo] })).toThrow(/inside the repository/);
    expect(() => menu.importPrivateMenu(core, { db: join(tmp(), "t.sqlite"), csv: inside, apply: false, guardDirs: [fakeRepo] })).toThrow(/inside the repository/);
    expect(() => menu.importPrivateMenu(core, { db: join(tmp(), "t.sqlite"), csv: join(fakeRepo, "nope.csv") })).toThrow(/not found/);
  });
});

describe("the repository keeps customer data out", () => {
  it("ignores the private-data folders and files", () => {
    const ig = readFileSync(join(repo, ".gitignore"), "utf8");
    for (const p of ["/private/", "*.private.csv", "/ShopData/", "*.sqlite"]) expect(ig).toContain(p);
  });

  it("--system-printer saves an installed (USB) printer and sends the same test page through the print queue, with a drawer pulse if asked", async () => {
    const db = join(tmp(), "t.sqlite");
    let sent: { name: string; bytes: Uint8Array } | null = null;
    let network = 0;
    const r = await setup.runSetup(core, { ...base(db), systemPrinter: "POS-80", drawer: true, drawerPin: 5 }, async () => { network++; }, async (name, bytes) => { sent = { name, bytes }; });
    expect(r.code).toBe(0);
    expect(network).toBe(0);
    expect(r.steps.find((x) => x.name === "printer")!.message).toMatch(/Printer "POS-80" saved .* pulse for the cash drawer/);
    expect(sent!.name).toBe("POS-80");
    expect([...sent!.bytes]).toEqual([...core.printerTestJob("Shop A", { paper: 80, openDrawer: true, drawerPin: 5 })]);
    const d = openDatabase(db);
    expect(new PrinterConfigService(d).get()).toMatchObject({ transport: "system", systemName: "POS-80", openDrawer: true, drawerPin: 5 });
    d.close();
  });
  it("--system-printer: a failing print gives exit code 3 but keeps the setup; a bad or doubled printer stops before anything is written", async () => {
    const db = join(tmp(), "t.sqlite");
    const bad = await setup.runSetup(core, { ...base(db), systemPrinter: "POS-80" }, async () => undefined, async () => { throw new Error('Could not find a printer called "POS-80" on this computer.'); });
    expect(bad.code).toBe(3);
    expect(bad.steps.find((x) => x.name === "printer")).toMatchObject({ ok: false });
    const db2 = join(tmp(), "t2.sqlite");
    await expect(setup.runSetup(core, { ...base(db2), systemPrinter: "A", printer: "192.168.1.5" })).rejects.toThrow(/either --printer .* or --system-printer/);
    await expect(setup.runSetup(core, { ...base(db2), systemPrinter: "bad\u0007name" })).rejects.toThrow(/does not look right/);
    const d = openDatabase(db2);
    expect(new UserService(d).count()).toBe(0); // nothing half-written
    d.close();
  });
  it("--printer-only with --system-printer tests an existing shop's printer without touching the owner", async () => {
    const db = join(tmp(), "t.sqlite");
    await setup.runSetup(core, base(db));
    let n = 0;
    const r = await setup.runSetup(core, { db, printerOnly: true, systemPrinter: "POS-58", paper: 58 }, async () => undefined, async (_name, bytes) => { n++; expect(Buffer.from(bytes).toString("latin1")).toContain("Paper: 58 mm"); });
    expect(r.code).toBe(0);
    expect(n).toBe(1);
  });
});
