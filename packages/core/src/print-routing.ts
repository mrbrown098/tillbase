import { randomUUID } from "node:crypto";
import type { Db } from "./db.js";
import { PrinterConfigService } from "./printer.js";
import { normalizeDevicePath } from "./device-print.js";
import type { KitchenTicket } from "./orders.js";

/**
 * Where a print job goes (ADR 0001, "Print routing").
 *
 * A shop can name several printers (kitchen, bar, receipt) and say which one a kind of job goes to, by category (a drink ticket to the bar)
 * and by station (a second counter's receipts to its own printer). Printers belong to the server computer: it is the one that sends bytes.
 * The single printer in the settings is still the default, so a shop that sets nothing up prints exactly as before.
 *
 * Which printer a job takes, first match wins:
 *   1. this kind of job + this station + this category      4. this kind of job, everywhere
 *   2. this kind of job + this category (any station)       5. the default printer from the settings (if one is set)
 *   3. this kind of job + this station (any category)       6. none: the caller says so, or saves a PDF
 */

export const jobKinds = ["receipt", "kitchen", "report"] as const;
export type JobKind = (typeof jobKinds)[number];
export const printerTransports = ["network", "system", "device"] as const;
export type PrinterTransport = (typeof printerTransports)[number];
export const printerProtocols = ["escpos", "text"] as const;
export type PrinterProtocol = (typeof printerProtocols)[number];

export interface PrinterInput {
  name: string;
  transport: PrinterTransport;
  /** network */
  host?: string;
  port?: number;
  /** system: the name the operating system lists */
  systemName?: string;
  /** device: COM3, /dev/usb/lp0, /dev/rfcomm0, /dev/cu.Name */
  devicePath?: string;
  /** Leave out to use the shop's receipt width. */
  paperMm?: 58 | 80 | null;
  /** escpos (almost every receipt printer) or text (plain text only, for printers that do not understand ESC/POS). */
  protocol?: PrinterProtocol;
  openDrawer?: boolean;
  drawerPin?: 2 | 5;
  drawerPulseMs?: number;
}

/** What a job is sent to. `id` is "default" for the printer in the settings. */
export interface PrinterTarget {
  id: string;
  name: string;
  transport: PrinterTransport;
  host: string;
  port: number;
  systemName: string;
  devicePath: string;
  paperMm: 58 | 80 | null;
  protocol: PrinterProtocol;
  openDrawer: boolean;
  drawerPin: 2 | 5;
  drawerPulseMs: number;
  isDefault: boolean;
}

export interface PrintRoute { id: string; jobKind: JobKind; stationId: string | null; categoryId: string | null; printerId: string }

const HOST = /^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f]/;
const MAX_PRINTERS = 20;

interface Row { id: string; name: string; transport: PrinterTransport; host: string; port: number; system_name: string; device_path: string; paper_mm: number | null; protocol: PrinterProtocol; open_drawer: number; drawer_pin: number; drawer_pulse_ms: number }
const toTarget = (r: Row): PrinterTarget => ({
  id: r.id, name: r.name, transport: r.transport, host: r.host, port: r.port, systemName: r.system_name, devicePath: r.device_path,
  paperMm: r.paper_mm === 58 || r.paper_mm === 80 ? r.paper_mm : null, protocol: r.protocol, openDrawer: r.open_drawer === 1,
  drawerPin: r.drawer_pin === 5 ? 5 : 2, drawerPulseMs: r.drawer_pulse_ms, isDefault: false,
});

export class PrintRouting {
  constructor(private readonly db: Db, private readonly now: () => number = Date.now, private readonly platform: string = process.platform) {}

  // ---- Printers -------------------------------------------------------------

  /** The default printer from the settings, if one is set up. */
  defaultPrinter(): PrinterTarget | null {
    const c = new PrinterConfigService(this.db).get();
    const set = c.transport === "system" ? !!c.systemName : !!c.host;
    if (!set) return null;
    return { id: "default", name: "Receipt printer", transport: c.transport, host: c.host, port: c.port, systemName: c.systemName, devicePath: "", paperMm: null, protocol: "escpos", openDrawer: c.openDrawer, drawerPin: c.drawerPin, drawerPulseMs: c.drawerPulseMs, isDefault: true };
  }

  list(): PrinterTarget[] {
    return (this.db.prepare("SELECT * FROM printers WHERE removed_at IS NULL ORDER BY created_at, rowid").all() as Row[]).map(toTarget);
  }
  get(id: string): PrinterTarget | null {
    if (id === "default") return this.defaultPrinter();
    const r = this.db.prepare("SELECT * FROM printers WHERE id = ? AND removed_at IS NULL").get(id) as Row | undefined;
    return r ? toTarget(r) : null;
  }

  private clean(input: PrinterInput): Omit<Row, "id"> {
    const name = String(input?.name ?? "").trim().replace(/\s+/g, " ");
    if (name.length < 1 || name.length > 60 || CONTROL.test(name)) throw new Error("Give the printer a name, up to 60 letters (for example Kitchen or Bar)");
    if (!printerTransports.includes(input.transport)) throw new Error("Choose how the printer is connected: network, installed on this computer, or a port/device");
    const protocol = input.protocol ?? "escpos";
    if (!printerProtocols.includes(protocol)) throw new Error("Choose ESC/POS or plain text");
    let host = "", port = 9100, systemName = "", devicePath = "";
    if (input.transport === "network") {
      host = String(input.host ?? "").trim();
      if (!host || !HOST.test(host)) throw new Error("That printer address does not look right. Use numbers like 192.168.1.50, or a name like printer.local");
      port = input.port ?? 9100;
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("The printer port must be a number between 1 and 65535 (most printers use 9100)");
    } else if (input.transport === "system") {
      systemName = String(input.systemName ?? "").trim();
      if (!systemName || systemName.length > 200 || CONTROL.test(systemName)) throw new Error("Choose which installed printer to use");
    } else {
      devicePath = normalizeDevicePath(String(input.devicePath ?? ""), this.platform);
    }
    const paper = input.paperMm ?? null;
    if (paper !== null && paper !== 58 && paper !== 80) throw new Error("Paper is 58 mm or 80 mm");
    const pin = input.drawerPin ?? 2;
    const pulse = input.drawerPulseMs ?? 50;
    if (pin !== 2 && pin !== 5) throw new Error("The cash drawer is wired to pin 2 (most drawers) or pin 5");
    if (!Number.isInteger(pulse) || pulse < 20 || pulse > 500) throw new Error("The drawer pulse must be between 20 and 500 milliseconds (the usual is 50)");
    return { name, transport: input.transport, host, port, system_name: systemName, device_path: devicePath, paper_mm: paper, protocol, open_drawer: input.openDrawer === true ? 1 : 0, drawer_pin: pin, drawer_pulse_ms: pulse };
  }

  add(input: PrinterInput): PrinterTarget {
    const v = this.clean(input);
    if ((this.db.prepare("SELECT COUNT(*) AS n FROM printers WHERE removed_at IS NULL").get() as { n: number }).n >= MAX_PRINTERS) throw new Error(`At most ${MAX_PRINTERS} printers can be added. Remove one first`);
    if (this.db.prepare("SELECT 1 FROM printers WHERE name = ? COLLATE NOCASE AND removed_at IS NULL").get(v.name)) throw new Error("A printer with that name already exists");
    const id = randomUUID();
    this.db.prepare(
      `INSERT INTO printers (id, name, transport, host, port, system_name, device_path, paper_mm, protocol, open_drawer, drawer_pin, drawer_pulse_ms, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, v.name, v.transport, v.host, v.port, v.system_name, v.device_path, v.paper_mm, v.protocol, v.open_drawer, v.drawer_pin, v.drawer_pulse_ms, new Date(this.now()).toISOString());
    return this.get(id)!;
  }

  update(id: string, input: PrinterInput): PrinterTarget {
    if (!this.get(id) || id === "default") throw new Error("Printer not found");
    const v = this.clean(input);
    if (this.db.prepare("SELECT 1 FROM printers WHERE name = ? COLLATE NOCASE AND removed_at IS NULL AND id <> ?").get(v.name, id)) throw new Error("A printer with that name already exists");
    this.db.prepare(
      `UPDATE printers SET name = ?, transport = ?, host = ?, port = ?, system_name = ?, device_path = ?, paper_mm = ?, protocol = ?, open_drawer = ?, drawer_pin = ?, drawer_pulse_ms = ? WHERE id = ?`,
    ).run(v.name, v.transport, v.host, v.port, v.system_name, v.device_path, v.paper_mm, v.protocol, v.open_drawer, v.drawer_pin, v.drawer_pulse_ms, id);
    return this.get(id)!;
  }

  /** Remove a printer and the routes that pointed at it. Jobs for those routes then fall back to the next match. */
  remove(id: string): PrinterTarget {
    const p = this.get(id);
    if (!p || id === "default") throw new Error("Printer not found");
    this.db.transaction(() => {
      this.db.prepare("DELETE FROM print_routes WHERE printer_id = ?").run(id);
      this.db.prepare("UPDATE printers SET removed_at = ? WHERE id = ?").run(new Date(this.now()).toISOString(), id);
    })();
    return p;
  }

  // ---- Routes ---------------------------------------------------------------

  routes(): PrintRoute[] {
    return (this.db.prepare("SELECT id, job_kind, station_id, category_id, printer_id FROM print_routes WHERE station_id IS NULL OR station_id IN (SELECT id FROM stations WHERE removed_at IS NULL) ORDER BY job_kind, rowid").all() as { id: string; job_kind: JobKind; station_id: string | null; category_id: string | null; printer_id: string }[])
      .map((r) => ({ id: r.id, jobKind: r.job_kind, stationId: r.station_id, categoryId: r.category_id, printerId: r.printer_id }));
  }

  /** Send this kind of job (for this station and category, either may be left out for "any") to a printer; `printerId` null clears the route. */
  setRoute(r: { jobKind: JobKind; stationId?: string | null; categoryId?: string | null; printerId: string | null }): PrintRoute[] {
    if (!jobKinds.includes(r.jobKind)) throw new Error("Choose receipt, kitchen or report");
    const stationId = r.stationId || null;
    const categoryId = r.categoryId || null;
    if (r.jobKind !== "kitchen" && categoryId) throw new Error("Only kitchen tickets can be sent by category");
    this.db.transaction(() => {
      if (stationId && !this.db.prepare("SELECT 1 FROM stations WHERE id = ? AND removed_at IS NULL").get(stationId)) throw new Error("Station not found");
      if (categoryId && !this.db.prepare("SELECT 1 FROM categories WHERE id = ?").get(categoryId)) throw new Error("Category not found");
      this.db.prepare("DELETE FROM print_routes WHERE job_kind = ? AND COALESCE(station_id, '') = ? AND COALESCE(category_id, '') = ?").run(r.jobKind, stationId ?? "", categoryId ?? "");
      if (r.printerId !== null) {
        if (!this.db.prepare("SELECT 1 FROM printers WHERE id = ? AND removed_at IS NULL").get(r.printerId)) throw new Error("Printer not found");
        this.db.prepare("INSERT INTO print_routes (id, job_kind, station_id, category_id, printer_id) VALUES (?, ?, ?, ?, ?)").run(randomUUID(), r.jobKind, stationId, categoryId, r.printerId);
      }
    })();
    return this.routes();
  }

  /** The printer a job takes (see the order at the top of this file), or null for none. */
  resolve(kind: JobKind, where: { stationId?: string | null; categoryId?: string | null } = {}): PrinterTarget | null {
    const st = where.stationId ?? null;
    const cat = kind === "kitchen" ? where.categoryId ?? null : null;
    const find = this.db.prepare("SELECT printer_id FROM print_routes WHERE job_kind = ? AND COALESCE(station_id, '') = ? AND COALESCE(category_id, '') = ? AND (station_id IS NULL OR station_id IN (SELECT id FROM stations WHERE removed_at IS NULL))");
    const tries: [string, string][] = [];
    if (st && cat) tries.push([st, cat]);
    if (cat) tries.push(["", cat]);
    if (st) tries.push([st, ""]);
    tries.push(["", ""]);
    for (const [s, c] of tries) {
      const hit = find.get(kind, s, c) as { printer_id: string } | undefined;
      const p = hit ? this.get(hit.printer_id) : null;
      if (p) return p;
    }
    return this.defaultPrinter();
  }

  // ---- PDF fallback ---------------------------------------------------------

  /** When on, a slip with no printer to go to (or whose printer failed) is also saved as a PDF in the printouts folder. Off by default. */
  pdfFallback(): boolean {
    return (this.db.prepare("SELECT value FROM settings WHERE key = 'printer.pdfFallback'").get() as { value: string } | undefined)?.value === "true";
  }
  setPdfFallback(on: boolean): boolean {
    this.db.prepare("INSERT INTO settings (key, value) VALUES ('printer.pdfFallback', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(on === true));
    return this.pdfFallback();
  }
}

/** One part of a ticket, bound for one printer. `target` is null when no printer takes those items. */
export interface TicketPart { target: PrinterTarget | null; ticket: KitchenTicket }

/**
 * Split a kitchen ticket between printers by the category of each item. Items that go to the same printer stay together,
 * in the order they were on the ticket; parts come out in the order their first item appears. An item with no category,
 * or from a screen that did not send one, follows the "any category" route.
 */
export function splitTicket(routing: PrintRouting, ticket: KitchenTicket, stationId: string | null = null): TicketPart[] {
  const parts = new Map<string, TicketPart>();
  for (const item of ticket.items) {
    const target = routing.resolve("kitchen", { stationId, categoryId: item.categoryId ?? null });
    const key = target?.id ?? "";
    const part = parts.get(key) ?? { target, ticket: { ...ticket, items: [] } };
    part.ticket.items.push(item);
    parts.set(key, part);
  }
  return [...parts.values()];
}
