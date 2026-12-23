import { describe, expect, it } from "vitest";
import { listInstalledPrinters, parsePrinterNames, printerTestJob, PrinterConfigService, openDatabase, type RunFn } from "../src/index.js";

describe("the printers installed on this computer", () => {
  it("lists Windows printers through the print service, one per line, ignoring blanks, repeats and odd lines", async () => {
    const calls: [string, string[]][] = [];
    const run: RunFn = async (cmd, args) => (calls.push([cmd, args]), { code: 0, stderr: "", stdout: "POS-80\r\n\r\nMicrosoft Print to PDF\r\nPOS-80\r\nbad\u0007name\r\n" });
    expect(await listInstalledPrinters({ platform: "win32", run })).toEqual(["POS-80", "Microsoft Print to PDF"]);
    expect(calls[0]![0]).toBe("powershell.exe");
    expect(calls[0]![1]).toContain("Get-Printer | ForEach-Object { $_.Name }");
  });
  it("uses CUPS on macOS and Linux", async () => {
    const run: RunFn = async (cmd, args) => (cmd === "lpstat" && args[0] === "-e" ? { code: 0, stderr: "", stdout: "EPSON_TM\nOffice_Laser\n" } : { code: 1, stderr: "" });
    expect(await listInstalledPrinters({ platform: "linux", run })).toEqual(["EPSON_TM", "Office_Laser"]);
  });
  it("gives an empty list, never an error, when the print service is missing or fails", async () => {
    expect(await listInstalledPrinters({ platform: "linux", run: async () => ({ code: null, stderr: "", error: Object.assign(new Error("x"), { code: "ENOENT" }) }) })).toEqual([]);
    expect(await listInstalledPrinters({ platform: "win32", run: async () => ({ code: 1, stderr: "boom" }) })).toEqual([]);
    expect(parsePrinterNames("")).toEqual([]);
    expect(parsePrinterNames("x".repeat(201))).toEqual([]);
  });
});

describe("printer settings: the drawer", () => {
  it("are kept in the settings table, default pin 2 / 50 ms, and survive a reload", () => {
    const db = openDatabase(":memory:");
    const svc = new PrinterConfigService(db);
    expect(svc.get()).toMatchObject({ drawerPin: 2, drawerPulseMs: 50 });
    svc.set({ drawerPin: 5, drawerPulseMs: 120 });
    expect(new PrinterConfigService(db).get()).toMatchObject({ drawerPin: 5, drawerPulseMs: 120 });
    db.prepare("UPDATE settings SET value = 'x' WHERE key = 'printer.drawerPulseMs'").run();
    expect(svc.get().drawerPulseMs).toBe(50); // a damaged value reads as the default
  });
});

describe("the printer test page", () => {
  const text = (b: Uint8Array) => Buffer.from(b).toString("latin1");
  it("has the shop name, the paper width and a full-width line of digits, for both widths", () => {
    const wide = text(printerTestJob("Shop A", { paper: 80 }));
    expect(wide).toContain("Shop A");
    expect(wide).toContain("Paper: 80 mm (48 characters)");
    expect(wide).toContain("1234567890".repeat(4) + "12345678");
    const narrow = text(printerTestJob("Shop A", { paper: 58 }));
    expect(narrow).toContain("Paper: 58 mm (32 characters)");
    expect(narrow).toContain("1234567890".repeat(3) + "12");
    expect(narrow).not.toContain("1234567890".repeat(4));
  });
  it("is cut off with a pulse only when the drawer is asked for", () => {
    const hx = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join(" ");
    expect(hx(printerTestJob("S", { paper: 80 }))).not.toContain("1b 70");
    expect(hx(printerTestJob("S", { paper: 80, openDrawer: true, drawerPin: 5 }))).toContain("1b 70 01 19 fa");
  });
});
