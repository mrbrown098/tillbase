import { beforeEach, describe, expect, it } from "vitest";
import { PrintRouting, PrinterConfigService, StationService, UserService, openDatabase, splitTicket, formatKitchenTicket, type Db, type KitchenTicket } from "../src/index.js";

let db: Db;
let r: PrintRouting;
let owner: string;
beforeEach(() => {
  db = openDatabase(":memory:");
  owner = new UserService(db).create({ name: "Owner A", pin: "1234", role: "owner" }).id;
  db.prepare("INSERT INTO categories (id, name) VALUES ('c-food', 'Food'), ('c-drinks', 'Drinks'), ('c-other', 'Other')").run();
  r = new PrintRouting(db, () => Date.parse("2026-12-24T10:00:00Z"), "linux");
});
const net = (name: string, host: string) => r.add({ name, transport: "network", host });

describe("printers", () => {
  it("adds network, installed and device printers and lists them", () => {
    const a = net("Kitchen", "192.168.1.50");
    const b = r.add({ name: "Bar", transport: "system", systemName: "POS-58", paperMm: 58 });
    const c = r.add({ name: "Back", transport: "device", devicePath: "/dev/usb/lp0", protocol: "text" });
    expect(r.list().map((p) => [p.name, p.transport, p.paperMm, p.protocol])).toEqual([["Kitchen", "network", null, "escpos"], ["Bar", "system", 58, "escpos"], ["Back", "device", null, "text"]]);
    expect(a.port).toBe(9100);
    expect(b.systemName).toBe("POS-58");
    expect(c.devicePath).toBe("/dev/usb/lp0");
  });

  it("checks every field in plain words", () => {
    expect(() => r.add({ name: "", transport: "network", host: "x" })).toThrow(/name/);
    expect(() => r.add({ name: "A", transport: "network", host: "bad host!" })).toThrow(/address/);
    expect(() => r.add({ name: "A", transport: "network", host: "1.2.3.4", port: 0 })).toThrow(/port/);
    expect(() => r.add({ name: "A", transport: "system", systemName: "" })).toThrow(/installed/);
    expect(() => r.add({ name: "A", transport: "device", devicePath: "/etc/passwd" })).toThrow(/Linux/);
    expect(() => r.add({ name: "A", transport: "network", host: "1.2.3.4", paperMm: 70 as never })).toThrow(/58 mm or 80/);
    expect(() => r.add({ name: "A", transport: "network", host: "1.2.3.4", drawerPin: 3 as never })).toThrow(/pin/);
    expect(() => r.add({ name: "A", transport: "network", host: "1.2.3.4", drawerPulseMs: 5 })).toThrow(/pulse/);
    expect(() => r.add({ name: "A", transport: "usb" as never })).toThrow(/connected/);
    net("Kitchen", "1.2.3.4");
    expect(() => net("kitchen", "1.2.3.5")).toThrow(/already exists/);
    for (let i = 0; i < 19; i++) net(`P${i}`, "1.2.3.4");
    expect(() => net("One more", "1.2.3.4")).toThrow(/At most 20/);
  });

  it("changes a printer and removes it with its routes", () => {
    const k = net("Kitchen", "1.2.3.4");
    expect(r.update(k.id, { name: "Hot kitchen", transport: "network", host: "1.2.3.9", port: 9101 })).toMatchObject({ name: "Hot kitchen", host: "1.2.3.9", port: 9101 });
    r.setRoute({ jobKind: "kitchen", printerId: k.id });
    expect(r.routes()).toHaveLength(1);
    r.remove(k.id);
    expect(r.list()).toEqual([]);
    expect(r.routes()).toEqual([]);
    expect(() => r.remove(k.id)).toThrow(/not found/);
    expect(() => r.remove("default")).toThrow(/not found/);
  });
});

describe("routing", () => {
  it("with nothing set up, the printer from the settings is used, as before; with none, null", () => {
    expect(r.resolve("kitchen")).toBeNull();
    new PrinterConfigService(db).set({ host: "10.0.0.5" });
    expect(r.resolve("kitchen")).toMatchObject({ id: "default", host: "10.0.0.5", isDefault: true });
    expect(r.resolve("receipt")?.id).toBe("default");
    new PrinterConfigService(db).set({ transport: "system", systemName: "POS-80" });
    expect(r.resolve("report")).toMatchObject({ id: "default", transport: "system", systemName: "POS-80" });
  });

  it("first match wins: station+category, category, station, kind, then the default", () => {
    new PrinterConfigService(db).set({ host: "10.0.0.5" });
    const stations = new StationService(db);
    const s2 = stations.create({ name: "Counter 2", kind: "counter" }, owner).id;
    const all = net("All", "1.1.1.1"), bar = net("Bar", "2.2.2.2"), c2 = net("C2", "3.3.3.3"), c2bar = net("C2 bar", "4.4.4.4");
    expect(r.resolve("kitchen", { categoryId: "c-drinks" })?.id).toBe("default");
    r.setRoute({ jobKind: "kitchen", printerId: all.id });
    expect(r.resolve("kitchen", { categoryId: "c-drinks" })?.name).toBe("All");
    r.setRoute({ jobKind: "kitchen", categoryId: "c-drinks", printerId: bar.id });
    expect(r.resolve("kitchen", { categoryId: "c-drinks" })?.name).toBe("Bar");
    expect(r.resolve("kitchen", { categoryId: "c-food" })?.name).toBe("All");
    expect(r.resolve("kitchen", { categoryId: null })?.name).toBe("All");
    r.setRoute({ jobKind: "kitchen", stationId: s2, printerId: c2.id });
    expect(r.resolve("kitchen", { stationId: s2, categoryId: "c-drinks" })?.name).toBe("Bar"); // category beats station
    expect(r.resolve("kitchen", { stationId: s2, categoryId: "c-food" })?.name).toBe("C2");
    r.setRoute({ jobKind: "kitchen", stationId: s2, categoryId: "c-drinks", printerId: c2bar.id });
    expect(r.resolve("kitchen", { stationId: s2, categoryId: "c-drinks" })?.name).toBe("C2 bar");
    expect(r.resolve("receipt", { stationId: s2 })?.id).toBe("default"); // kitchen routes do not leak into receipts
  });

  it("a route replaces the earlier one for the same key and can be cleared; receipts do not route by category", () => {
    const a = net("A", "1.1.1.1"), b = net("B", "2.2.2.2");
    r.setRoute({ jobKind: "receipt", printerId: a.id });
    r.setRoute({ jobKind: "receipt", printerId: b.id });
    expect(r.routes()).toHaveLength(1);
    expect(r.resolve("receipt")?.name).toBe("B");
    r.setRoute({ jobKind: "receipt", printerId: null });
    expect(r.resolve("receipt")).toBeNull();
    expect(() => r.setRoute({ jobKind: "receipt", categoryId: "c-food", printerId: a.id })).toThrow(/Only kitchen/);
    expect(() => r.setRoute({ jobKind: "kitchen", categoryId: "nope", printerId: a.id })).toThrow(/Category not found/);
    expect(() => r.setRoute({ jobKind: "kitchen", stationId: "nope", printerId: a.id })).toThrow(/Station not found/);
    expect(() => r.setRoute({ jobKind: "kitchen", printerId: "nope" })).toThrow(/Printer not found/);
    expect(() => r.setRoute({ jobKind: "label" as never, printerId: a.id })).toThrow(/receipt, kitchen or report/);
  });

  it("a removed station does not break routing", () => {
    const stations = new StationService(db);
    const s = stations.create({ name: "C2", kind: "counter" }, owner).id;
    const p = net("P", "1.1.1.1");
    r.setRoute({ jobKind: "receipt", stationId: s, printerId: p.id });
    stations.remove(s);
    expect(r.resolve("receipt", { stationId: s })).toBeNull();
  });
});

const ticket = (items: KitchenTicket["items"]): KitchenTicket => ({ orderId: "o1", token: 7, type: "dine_in", tableLabel: "T5", note: "no rush", items });
const line = (name: string, categoryId?: string | null) => ({ name, qty: 1, modifiers: [], note: null, ...(categoryId !== undefined ? { categoryId } : {}) });

describe("splitting a kitchen ticket", () => {
  it("sends drinks to the bar and food to the kitchen, keeping order, and the order note on each part", () => {
    const k = net("Kitchen", "1.1.1.1"), b = net("Bar", "2.2.2.2");
    r.setRoute({ jobKind: "kitchen", printerId: k.id });
    r.setRoute({ jobKind: "kitchen", categoryId: "c-drinks", printerId: b.id });
    const parts = splitTicket(r, ticket([line("Item A", "c-food"), line("Item B", "c-drinks"), line("Item C", "c-food"), line("Item D")]));
    expect(parts.map((p) => [p.target?.name, p.ticket.items.map((i) => i.name)])).toEqual([["Kitchen", ["Item A", "Item C", "Item D"]], ["Bar", ["Item B"]]]);
    expect(parts.every((p) => p.ticket.token === 7 && p.ticket.note === "no rush")).toBe(true);
  });

  it("is one part for one printer, and null target parts when nothing takes the items", () => {
    expect(splitTicket(r, ticket([line("Item A", "c-food")]))).toMatchObject([{ target: null }]);
    const k = net("Kitchen", "1.1.1.1");
    r.setRoute({ jobKind: "kitchen", categoryId: "c-food", printerId: k.id });
    const parts = splitTicket(r, ticket([line("Item A", "c-food"), line("Item B", "c-other")]));
    expect(parts.map((p) => [p.target?.name ?? null, p.ticket.items.length])).toEqual([["Kitchen", 1], [null, 1]]);
  });

  it("puts the printer's name at the top of its slip", () => {
    const t = ticket([line("Item B")]);
    expect(formatKitchenTicket(t, { width: 32 }).split("\n")[0]).toBe("KITCHEN  #7");
    expect(formatKitchenTicket(t, { width: 32, label: "BAR" }).split("\n")[0]).toBe("BAR  #7");
  });
});

describe("pdf fallback setting", () => {
  it("is off until switched on", () => {
    expect(r.pdfFallback()).toBe(false);
    expect(r.setPdfFallback(true)).toBe(true);
    expect(r.setPdfFallback(false)).toBe(false);
  });
});
