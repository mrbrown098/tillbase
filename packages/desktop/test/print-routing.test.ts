import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OrderService, ProductService, normalizeDevicePath, openDatabase, type Db } from "@tillbase/core";
import { createHandlers } from "../electron/handlers";
import type { TillbaseApi } from "../shared/api";

// A port name that is valid on whichever system the test runs on.
const PORT = process.platform === "win32" ? "COM3" : process.platform === "darwin" ? "/dev/cu.PrinterA" : "/dev/usb/lp0";
const normalizePort = (p: string) => normalizeDevicePath(p);

const text = (b: Uint8Array) => Buffer.from(b).toString("latin1");

let db: Db;
let api: TillbaseApi;
let net: { host: string; bytes: Uint8Array }[];
let sys: { name: string; bytes: Uint8Array }[];
let dev: { path: string; bytes: Uint8Array }[];
let fail: Set<string>;
let dir: string;
let orders: OrderService;
let food: string, drink: string;

beforeEach(async () => {
  net = []; sys = []; dev = []; fail = new Set();
  dir = mkdtempSync(join(tmpdir(), "tb-printouts-"));
  db = openDatabase(":memory:");
  api = createHandlers(db, "T1", Date.now, {
    printing: {
      send: async (h, _p, bytes) => { if (fail.has(h)) throw new Error(`The printer at ${h} did not answer.`); net.push({ host: h, bytes }); },
      sendSystem: async (name, bytes) => void sys.push({ name, bytes }),
      sendDevice: async (path, bytes) => void dev.push({ path, bytes }),
      listDevices: async () => ["COM3"],
      fallbackDir: join(dir, "printouts"),
    },
  });
  await api.setupOwner("Boss", "1111");
  db.prepare("INSERT INTO categories (id, name) VALUES ('c-food', 'Food'), ('c-drinks', 'Drinks')").run();
  const p = new ProductService(db);
  food = p.create({ name: "Item A", priceMinor: 1_000, trackStock: false, categoryId: "c-food" }).id;
  drink = p.create({ name: "Item B", priceMinor: 300, trackStock: false, categoryId: "c-drinks" }).id;
  orders = new OrderService(db, "T1");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

let n = 0;
const ticket = (...ids: string[]) => { const o = orders.create({ type: "dine_in", tableLabel: `T${++n}` }); for (const id of ids) orders.addItem(o.id, { productId: id, qty: 1 }); return orders.sendToKitchen(o.id); };
const printers = async () => {
  const k = await api.savePrinter(null, { name: "Kitchen", transport: "network", host: "10.0.0.1" });
  const b = await api.savePrinter(null, { name: "Bar", transport: "system", systemName: "POS-58", paperMm: 58 });
  return { k, b };
};

describe("print routing through the app", () => {
  it("with no printers and none in the settings, nothing is sent (the screen uses its print window, as before)", async () => {
    expect(await api.printKitchenTicket(ticket(food))).toEqual({ status: "no_printer" });
    expect(readdirSync(dir)).toEqual([]);
  });

  it("with only the old printer set, a ticket goes there whole, headed KITCHEN, exactly as before", async () => {
    await api.setPrinter({ host: "10.0.0.9" });
    expect(await api.printKitchenTicket(ticket(food, drink))).toEqual({ status: "printed" });
    expect(net).toHaveLength(1);
    expect(net[0]!.host).toBe("10.0.0.9");
    expect(text(net[0]!.bytes)).toContain("KITCHEN  #1");
  });

  it("splits a ticket between the kitchen and the bar by category, each headed with its printer and cut to its paper", async () => {
    const { k, b } = await printers();
    await api.setPrintRoute({ jobKind: "kitchen", printerId: k.id });
    await api.setPrintRoute({ jobKind: "kitchen", categoryId: "c-drinks", printerId: b.id });
    expect(await api.printKitchenTicket(ticket(food, drink))).toEqual({ status: "printed" });
    expect(net.map((x) => x.host)).toEqual(["10.0.0.1"]);
    expect(sys.map((x) => x.name)).toEqual(["POS-58"]);
    const kitchen = text(net[0]!.bytes), bar = text(sys[0]!.bytes);
    expect(kitchen).toContain("KITCHEN  #1");
    expect(kitchen).toContain("1 x Item A");
    expect(kitchen).not.toContain("Item B");
    expect(bar).toContain("BAR  #1");
    expect(bar).toContain("1 x Item B");
    expect(bar).not.toContain("Item A");
  });

  it("a drink-only order goes only to the bar", async () => {
    const { k, b } = await printers();
    await api.setPrintRoute({ jobKind: "kitchen", printerId: k.id });
    await api.setPrintRoute({ jobKind: "kitchen", categoryId: "c-drinks", printerId: b.id });
    await api.printKitchenTicket(ticket(drink));
    expect(net).toHaveLength(0);
    expect(sys).toHaveLength(1);
  });

  it("reports which printer failed and still prints on the others", async () => {
    const { k, b } = await printers();
    await api.setPrintRoute({ jobKind: "kitchen", printerId: k.id });
    await api.setPrintRoute({ jobKind: "kitchen", categoryId: "c-drinks", printerId: b.id });
    fail.add("10.0.0.1");
    const r = await api.printKitchenTicket(ticket(food, drink));
    expect(r).toEqual({ status: "failed", message: "KITCHEN: The printer at 10.0.0.1 did not answer." });
    expect(sys).toHaveLength(1); // the bar's part still went
  });

  it("items with no printer to go to are called out, not dropped silently", async () => {
    const { b } = await printers();
    await api.setPrintRoute({ jobKind: "kitchen", categoryId: "c-drinks", printerId: b.id });
    const r = await api.printKitchenTicket(ticket(food, drink));
    expect(r).toMatchObject({ status: "failed", message: expect.stringMatching(/no printer to go to/) });
    expect(sys).toHaveLength(1);
  });

  it("sends receipts to a receipt printer of its own, and reports to another; the drawer follows the receipt printer", async () => {
    const rec = await api.savePrinter(null, { name: "Counter", transport: "device", devicePath: PORT, openDrawer: true, drawerPin: 5 });
    await api.setPrintRoute({ jobKind: "receipt", printerId: rec.id });
    expect(await api.testPrinter(rec.id, true)).toEqual({ status: "printed" });
    expect(dev.map((x) => x.path)).toEqual([normalizePort(PORT)]);
    expect(Buffer.from(dev[0]!.bytes).toString("hex")).toContain("1b7001"); // pin 5
    await api.openCashDrawer();
    expect(dev).toHaveLength(2);
  });

  it("a plain-text printer gets plain text, with no ESC/POS commands", async () => {
    const p = await api.savePrinter(null, { name: "Office", transport: "network", host: "10.0.0.7", protocol: "text" });
    await api.setPrintRoute({ jobKind: "kitchen", printerId: p.id });
    await api.printKitchenTicket(ticket(food));
    const bytes = net[0]!.bytes;
    expect(bytes.includes(0x1b)).toBe(false);
    expect(text(bytes)).toContain("KITCHEN  #1");
    expect(bytes[bytes.length - 1]).toBe(0x0c);
  });

  it("saves a PDF copy when there is no printer (or it failed) and the fallback is on, and not otherwise", async () => {
    await api.printKitchenTicket(ticket(food));
    expect(readdirSync(dir)).toEqual([]); // off by default
    expect(await api.setPrintPdfFallback(true)).toBe(true);
    const r = await api.printKitchenTicket(ticket(food));
    expect(r.status).toBe("no_printer");
    const saved = (r as { savedTo?: string }).savedTo!;
    expect(saved.startsWith(join(dir, "printouts"))).toBe(true);
    const pdf = readFileSync(saved).toString("latin1");
    expect(pdf.startsWith("%PDF-1.4")).toBe(true);
    expect(pdf).toContain("1 x Item A");
    // a failed printer also keeps the slip
    await api.setPrinter({ host: "10.0.0.5" });
    fail.add("10.0.0.5");
    const f = await api.printKitchenTicket(ticket(food));
    expect(f).toMatchObject({ status: "failed", savedTo: expect.stringContaining("printouts") });
    // a good print writes none
    fail.clear();
    const before = readdirSync(join(dir, "printouts")).length;
    expect(await api.printKitchenTicket(ticket(food))).toEqual({ status: "printed" });
    expect(readdirSync(join(dir, "printouts")).length).toBe(before);
  });

  it("is owner only, validated and audited", async () => {
    const p = await api.savePrinter(null, { name: "Kitchen", transport: "network", host: "10.0.0.1" });
    await expect(api.savePrinter(null, { name: "X", transport: "device", devicePath: "C:\\x" })).rejects.toThrow();
    expect((await api.listPrinters()).printers.map((x) => x.name)).toEqual(["Kitchen"]);
    expect(await api.listDevicePorts()).toEqual(["COM3"]);
    await api.setPrintRoute({ jobKind: "kitchen", printerId: p.id });
    expect((await api.listPrinters()).routes).toHaveLength(1);
    await api.removePrinter(p.id);
    expect((await api.listPrinters()).routes).toHaveLength(0);
    const actions = (await api.listAudit({})).map((e) => e.action);
    for (const a of ["printer.add", "printer.route", "printer.remove"]) expect(actions).toContain(a);
    await api.createStaff({ name: "Cashier A", pin: "2222", role: "cashier" });
    await api.logout();
    await api.login((await api.loginUsers()).find((u) => u.name === "Cashier A")!.id, "2222");
    await expect(api.listPrinters()).rejects.toThrow(/permission/);
    await expect(api.savePrinter(null, { name: "X", transport: "network", host: "1.1.1.1" })).rejects.toThrow(/permission/);
    await expect(api.testPrinter("default")).rejects.toThrow(/permission/);
    await expect(api.listDevicePorts()).rejects.toThrow(/permission/);
  });
});
