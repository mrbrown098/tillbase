import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { listDevicePrinters, normalizeDevicePath, plainTextJob, textToPdf, writeToDevice, PrintError } from "../src/index.js";

describe("device printer paths", () => {
  it("accepts the shapes of real printer devices on each system", () => {
    expect(normalizeDevicePath("COM3", "win32")).toBe("\\\\.\\COM3");
    expect(normalizeDevicePath("\\\\.\\com12", "win32")).toBe("\\\\.\\COM12");
    expect(normalizeDevicePath("/dev/usb/lp0", "linux")).toBe("/dev/usb/lp0");
    expect(normalizeDevicePath("/dev/rfcomm0", "linux")).toBe("/dev/rfcomm0");
    expect(normalizeDevicePath("/dev/ttyUSB1", "linux")).toBe("/dev/ttyUSB1");
    expect(normalizeDevicePath("/dev/cu.BluetoothPrinter-1", "darwin")).toBe("/dev/cu.BluetoothPrinter-1");
  });

  it("refuses anything that could be an ordinary file or another system's path", () => {
    for (const p of ["C:\\Windows\\win.ini", "COM0", "COM", "LPT1", "\\\\server\\share", "COM3 > x", "/etc/passwd", "/dev/sda", "/dev/null", "/dev/usb/lp0/../../sda", "/tmp/file", ""]) {
      expect(() => normalizeDevicePath(p, "win32"), p).toThrow(/COM3/);
      expect(() => normalizeDevicePath(p, "linux"), p).toThrow(/Linux/);
    }
    for (const p of ["/dev/cu.", "/dev/cu.a/../../sda", "/etc/passwd", "/dev/cu.x y", "COM3"]) expect(() => normalizeDevicePath(p, "darwin"), p).toThrow(/Mac/);
    expect(() => normalizeDevicePath("COM3", "linux")).toThrow();
  });

  it("explains a missing printer port in plain words, and writes nothing to a path it does not allow", async () => {
    await expect(writeToDevice("/dev/usb/lp9", new Uint8Array([1]), "linux")).rejects.toThrow(PrintError);
    await expect(writeToDevice("/dev/usb/lp9", new Uint8Array([1]), "linux")).rejects.toThrow(/not found/);
    const dir = mkdtempSync(join(tmpdir(), "tb-dev-"));
    try { await expect(writeToDevice(join(dir, "x"), new Uint8Array([1]), "linux")).rejects.toThrow(/looks like/); } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("lists candidate devices per system and returns nothing on trouble", async () => {
    expect(await listDevicePrinters({ platform: "win32", run: async () => ({ code: 0, stderr: "", stdout: "COM10\r\ncom3\r\nnonsense\r\nCOM3\r\n" }) })).toEqual(["COM3", "COM10"]);
    expect(await listDevicePrinters({ platform: "win32", run: async () => ({ code: 1, stderr: "x" }) })).toEqual([]);
    const dev = async (p: string) => (p === "/dev" ? ["tty0", "rfcomm0", "ttyUSB0", "lp0", "sda"] : ["lp1", "hub"]);
    expect(await listDevicePrinters({ platform: "linux", readDir: dev })).toEqual(["/dev/lp0", "/dev/rfcomm0", "/dev/ttyUSB0", "/dev/usb/lp1"]);
    expect(await listDevicePrinters({ platform: "darwin", readDir: async () => ["cu.Printer", "tty.Printer", "cu.Bluetooth-Incoming-Port"] })).toEqual(["/dev/cu.Bluetooth-Incoming-Port", "/dev/cu.Printer"]);
    expect(await listDevicePrinters({ platform: "linux", readDir: async () => { throw new Error("no"); } })).toEqual([]);
  });
});

describe("plain text job", () => {
  it("is the text with CR LF line ends and a form feed, with no ESC/POS commands", () => {
    const b = [...plainTextJob("Item A\nTotal é 5", { feedLines: 1 })];
    expect(b.slice(0, 8)).toEqual([..."Item A"].map((c) => c.charCodeAt(0)).concat([0x0d, 0x0a]));
    expect(b.includes(0x1b)).toBe(false);
    expect(b[b.length - 1]).toBe(0x0c);
    expect(String.fromCharCode(...b)).toContain("Total e 5"); // accents dropped like on ESC/POS
  });
});

describe("text to PDF", () => {
  const read = (b: Uint8Array) => Buffer.from(b).toString("latin1");
  it("makes a valid one-page PDF as wide as the paper, with the text in it", () => {
    const pdf = read(textToPdf("SHOP A\nItem A (x2)  5.00\n\\ back", { widthMm: 80, title: "Receipt 1", now: new Date("2026-12-24T10:00:00Z") }));
    expect(pdf.startsWith("%PDF-1.4\n")).toBe(true);
    expect(pdf.trimEnd().endsWith("%%EOF")).toBe(true);
    expect(pdf).toContain("/MediaBox [0 0 226.8 ");
    expect(pdf).toContain("(SHOP A) Tj");
    expect(pdf).toContain("(Item A \\(x2\\)  5.00) Tj");
    expect(pdf).toContain("(\\\\ back) Tj");
    expect(pdf).toContain("/Title (Receipt 1)");
    expect(pdf).toContain("/CreationDate (D:20261224100000Z)");
    // the cross-reference table points at the real objects
    const start = Number(/startxref\n(\d+)/.exec(pdf)![1]);
    expect(pdf.slice(start, start + 4)).toBe("xref");
    const offsets = [...pdf.slice(start).matchAll(/(\d{10}) 00000 n/g)].map((m) => Number(m[1]));
    offsets.forEach((o, i) => expect(pdf.slice(o, o + 7)).toBe(`${i + 1} 0 obj`));
  });
  it("wraps long lines, keeps Latin-1 letters, shows other scripts as ?, and is taller for more lines", () => {
    const a = read(textToPdf("x".repeat(100), { widthMm: 58 }));
    expect(a.match(/\) Tj/g)).toHaveLength(4); // 32 columns on 58 mm
    expect(read(textToPdf("Café ñ \u0627\u0644"))).toContain("(Caf\\351 \\361 ??) Tj");
    const h = (t: string) => Number(/MediaBox \[0 0 [\d.]+ (\d+)\]/.exec(read(textToPdf(t)))![1]);
    expect(h("a\n".repeat(50))).toBeGreaterThan(h("a"));
  });
});
