import { open, readdir } from "node:fs/promises";
import { PrintError, runCommand, type RunFn } from "./system-print.js";

/**
 * Printers that show up as a device on this computer rather than in the print queue or on the network:
 *  - Windows: a serial port such as COM3 (a USB-to-serial printer, or a Bluetooth printer once Windows has made its outgoing COM port)
 *  - Linux:   /dev/usb/lp0 (USB), /dev/rfcomm0 (Bluetooth, after `rfcomm bind`), /dev/ttyUSB0, /dev/ttyACM0
 *  - macOS:   /dev/cu.<name> (a paired Bluetooth printer or a USB serial adapter)
 * The path is checked against a short list of shapes so the app can never be pointed at an ordinary file.
 */

export type DevicePlatform = "win32" | "linux" | "darwin";

const WIN = /^(?:\\\\\.\\)?COM([1-9]\d{0,2})$/i;
const LINUX = /^\/dev\/(?:usb\/lp\d{1,2}|lp\d{1,2}|rfcomm\d{1,2}|ttyUSB\d{1,2}|ttyACM\d{1,2}|ttyS\d{1,2})$/;
const MAC = /^\/dev\/cu\.[A-Za-z0-9._-]{1,60}$/;

/** The path in the form the system wants, or an error in plain words. */
export function normalizeDevicePath(input: string, platform: string = process.platform): string {
  const p = String(input ?? "").trim();
  if (platform === "win32") {
    const m = WIN.exec(p);
    if (!m) throw new Error("On Windows a device printer is a port like COM3");
    return `\\\\.\\COM${m[1]}`;
  }
  if (platform === "darwin") {
    if (!MAC.test(p) || p.includes("..")) throw new Error("On a Mac a device printer looks like /dev/cu.PrinterName");
    return p;
  }
  if (!LINUX.test(p)) throw new Error("On Linux a device printer looks like /dev/usb/lp0, /dev/rfcomm0 or /dev/ttyUSB0");
  return p;
}

/** Write the bytes to the device. Fails with a message a cashier can act on; never hangs (20 seconds). */
export async function writeToDevice(path: string, bytes: Uint8Array, platform: string = process.platform): Promise<void> {
  const target = normalizeDevicePath(path, platform);
  const work = (async () => {
    let handle;
    try {
      handle = await open(target, "w"); // "w" on a device does not erase anything: there is nothing to truncate
      await handle.write(bytes);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      throw new PrintError(
        code === "ENOENT" ? `The printer port ${path} was not found. Check that the printer is on and connected.`
        : code === "EACCES" || code === "EPERM" ? `This computer does not let Tillbase use ${path}. On Linux, add your user to the group that owns it (usually "lp" or "dialout").`
        : code === "EBUSY" ? `${path} is in use by another program.`
        : `Could not send to ${path}${code ? ` (${code})` : ""}.`,
      );
    } finally {
      await handle?.close().catch(() => undefined);
    }
  })();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new PrintError(`The printer on ${path} did not answer. Check that it is on.`)), 20_000); });
  try { await Promise.race([work, timeout]); } finally { clearTimeout(timer); }
}

/** Devices this computer has that could be a printer, for a "find my printer" list. Empty on any trouble. */
export async function listDevicePrinters(opts: { platform?: string; run?: RunFn; readDir?: (p: string) => Promise<string[]> } = {}): Promise<string[]> {
  const platform = opts.platform ?? process.platform;
  const readDir = opts.readDir ?? ((p: string) => readdir(p));
  try {
    if (platform === "win32") {
      const r = await (opts.run ?? runCommand)("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "[System.IO.Ports.SerialPort]::GetPortNames()"], {});
      if (r.error || r.code !== 0) return [];
      return [...new Set((r.stdout ?? "").split(/\r?\n/).map((l) => l.trim().toUpperCase()).filter((l) => WIN.test(l)))].sort((a, b) => Number(a.slice(3)) - Number(b.slice(3)));
    }
    const out: string[] = [];
    if (platform === "darwin") for (const n of await readDir("/dev")) if (n.startsWith("cu.")) out.push(`/dev/${n}`);
    if (platform === "linux") {
      for (const n of await readDir("/dev").catch(() => [] as string[])) if (/^(lp\d+|rfcomm\d+|ttyUSB\d+|ttyACM\d+)$/.test(n)) out.push(`/dev/${n}`);
      for (const n of await readDir("/dev/usb").catch(() => [] as string[])) if (/^lp\d+$/.test(n)) out.push(`/dev/usb/${n}`);
    }
    return out.filter((p) => { try { normalizeDevicePath(p, platform); return true; } catch { return false; } }).sort();
  } catch {
    return [];
  }
}
