import { describe, expect, it } from "vitest";
import { defaultPrinterName, parseLpstatDefault, parseWindowsDefault } from "../electron/default-printer";

describe("default printer lookup (Electron 36 no longer reports it)", () => {
  it("reads lpstat output", () => {
    expect(parseLpstatDefault("system default destination: Printer_A\n")).toBe("Printer_A");
    expect(parseLpstatDefault("system default destination: Office Printer 2  \r\n")).toBe("Office Printer 2");
    expect(parseLpstatDefault("no system default destination\n")).toBeNull();
    expect(parseLpstatDefault("")).toBeNull();
  });
  it("reads the Windows output", () => {
    expect(parseWindowsDefault("Printer A\r\n")).toBe("Printer A");
    expect(parseWindowsDefault("\r\n  \r\n")).toBeNull();
  });
  it("uses the right command per system and never throws", async () => {
    const calls: string[] = [];
    expect(await defaultPrinterName("linux", async (f, a) => { calls.push(f + " " + a.join(" ")); return "system default destination: P1\n"; })).toBe("P1");
    expect(await defaultPrinterName("darwin", async () => "system default destination: P2")).toBe("P2");
    expect(await defaultPrinterName("win32", async (f) => { calls.push(f); return "P3\r\n"; })).toBe("P3");
    expect(calls).toEqual(["lpstat -d", "powershell.exe"]);
    expect(await defaultPrinterName("linux", async () => { throw new Error("lpstat: not found"); })).toBeNull();
  });
});
