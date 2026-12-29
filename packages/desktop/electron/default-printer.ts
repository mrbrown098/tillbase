import { execFile } from "node:child_process";

/**
 * The name of the printer this computer uses by default, or null when that cannot be found.
 *
 * Electron used to say this in `PrinterInfo.isDefault`; Electron 36 removed it (Chromium dropped it), so the
 * app asks the operating system. Never throws and never waits more than a few seconds: the printer list must
 * still open when the lookup fails.
 */

/** `lpstat -d` prints "system default destination: NAME" (macOS and Linux) or "no system default destination". */
export function parseLpstatDefault(output: string): string | null {
  const m = /system default destination:\s*(.+?)\s*$/im.exec(output);
  return m && m[1] ? m[1] : null;
}

/** Windows: the PowerShell command below prints the printer's name, or nothing. */
export function parseWindowsDefault(output: string): string | null {
  const name = output.split(/\r?\n/).map((l) => l.trim()).find((l) => l.length > 0);
  return name ?? null;
}

type Exec = (file: string, args: string[], timeoutMs: number) => Promise<string>;

const run: Exec = (file, args, timeoutMs) =>
  new Promise((resolve, reject) => {
    execFile(file, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 64 * 1024 }, (err, stdout) => (err ? reject(err) : resolve(String(stdout))));
  });

export async function defaultPrinterName(platform: NodeJS.Platform = process.platform, exec: Exec = run): Promise<string | null> {
  try {
    if (platform === "win32") {
      const out = await exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "(Get-CimInstance -ClassName Win32_Printer | Where-Object { $_.Default }).Name"], 4000);
      return parseWindowsDefault(out);
    }
    return parseLpstatDefault(await exec("lpstat", ["-d"], 3000));
  } catch {
    return null;
  }
}
