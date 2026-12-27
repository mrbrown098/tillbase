import type { PrinterInput, PrinterTarget, PrintRoute } from "../../shared/api";

export interface PrinterForm {
  name: string;
  transport: "system" | "network" | "device";
  host: string;
  port: string;
  systemName: string;
  devicePath: string;
  paperMm: "" | "58" | "80";
  protocol: "escpos" | "text";
  openDrawer: boolean;
  drawerPin: "2" | "5";
  pulse: string;
}

export const emptyForm = (): PrinterForm => ({
  name: "", transport: "system", host: "", port: "9100", systemName: "", devicePath: "", paperMm: "", protocol: "escpos", openDrawer: false, drawerPin: "2", pulse: "50",
});

export const formFrom = (p: PrinterTarget): PrinterForm => ({
  name: p.name, transport: p.transport, host: p.host, port: String(p.port), systemName: p.systemName, devicePath: p.devicePath,
  paperMm: p.paperMm === null ? "" : (String(p.paperMm) as "58" | "80"), protocol: p.protocol, openDrawer: p.openDrawer, drawerPin: String(p.drawerPin) as "2" | "5", pulse: String(p.drawerPulseMs),
});

/** The pulse and port boxes hold digits only; the backend checks everything again. Returns the input to save, or a plain reason it cannot be. */
export function formToInput(f: PrinterForm): { input: PrinterInput } | { error: string } {
  if (f.name.trim() === "") return { error: "Give the printer a name, for example Kitchen or Bar." };
  const pulse = Number(f.pulse);
  if (!/^\d+$/.test(f.pulse) || pulse < 20 || pulse > 500) return { error: "The drawer pulse is a number from 20 to 500 (the usual is 50)." };
  const input: PrinterInput = {
    name: f.name.trim(), transport: f.transport, paperMm: f.paperMm === "" ? null : (Number(f.paperMm) as 58 | 80), protocol: f.protocol,
    openDrawer: f.openDrawer, drawerPin: Number(f.drawerPin) as 2 | 5, drawerPulseMs: pulse,
  };
  if (f.transport === "network") {
    const port = Number(f.port);
    if (f.host.trim() === "") return { error: "Type the printer's address, like 192.168.1.50." };
    if (!/^\d+$/.test(f.port) || port < 1 || port > 65535) return { error: "The port is a number from 1 to 65535 (most printers use 9100)." };
    input.host = f.host.trim();
    input.port = port;
  } else if (f.transport === "system") {
    if (f.systemName.trim() === "") return { error: "Choose which installed printer to use." };
    input.systemName = f.systemName.trim();
  } else {
    if (f.devicePath.trim() === "") return { error: "Choose or type the port, like COM3 or /dev/usb/lp0." };
    input.devicePath = f.devicePath.trim();
  }
  return { input };
}

/** How a printer is connected, in a few plain words. */
export function connectionWords(p: Pick<PrinterTarget, "transport" | "host" | "port" | "systemName" | "devicePath">): string {
  if (p.transport === "network") return `Network printer at ${p.host}:${p.port}`;
  if (p.transport === "system") return `Installed on this computer: ${p.systemName}`;
  return `Port ${p.devicePath}`;
}

/** The printer a route sends to, exactly for this kind, station and category ("" when the main printer is used). */
export function routeChoice(routes: readonly PrintRoute[], jobKind: PrintRoute["jobKind"], stationId: string | null = null, categoryId: string | null = null): string {
  return routes.find((r) => r.jobKind === jobKind && r.stationId === stationId && r.categoryId === categoryId)?.printerId ?? "";
}

/** Plain text of a backend error (the part after the IPC wrapper). */
export function plain(message: string): string {
  return message.replace(/^Error invoking remote method '[^']*': /, "").replace(/^Error: /, "");
}
