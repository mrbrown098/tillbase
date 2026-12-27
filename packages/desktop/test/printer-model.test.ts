import { describe, expect, it } from "vitest";
import type { PrintRoute } from "../shared/api";
import { connectionWords, emptyForm, formFrom, formToInput, plain, routeChoice } from "../renderer/src/printer-model";

describe("printer form", () => {
  it("asks for a name first, then what the connection needs", () => {
    expect("error" in formToInput(emptyForm())).toBe(true);
    const f = { ...emptyForm(), name: "Kitchen" };
    expect(formToInput(f)).toEqual({ error: "Choose which installed printer to use." });
    expect(formToInput({ ...f, transport: "network" })).toEqual({ error: "Type the printer's address, like 192.168.1.50." });
    expect("error" in formToInput({ ...f, transport: "network", host: "10.0.0.5", port: "70000" })).toBe(true);
    expect("error" in formToInput({ ...f, transport: "device" })).toBe(true);
  });
  it("checks the drawer pulse", () => {
    const f = { ...emptyForm(), name: "Bar", systemName: "POS-80" };
    expect("error" in formToInput({ ...f, pulse: "10" })).toBe(true);
    expect("error" in formToInput({ ...f, pulse: "501" })).toBe(true);
    expect("error" in formToInput({ ...f, pulse: "5x" })).toBe(true);
    expect(formToInput({ ...f, pulse: "120", drawerPin: "5", openDrawer: true, paperMm: "58" })).toEqual({
      input: { name: "Bar", transport: "system", systemName: "POS-80", paperMm: 58, protocol: "escpos", openDrawer: true, drawerPin: 5, drawerPulseMs: 120 },
    });
  });
  it("builds a network input with a number port, and trims", () => {
    expect(formToInput({ ...emptyForm(), name: " Pass ", transport: "network", host: " 192.168.1.51 ", port: "9100" })).toEqual({
      input: { name: "Pass", transport: "network", host: "192.168.1.51", port: 9100, paperMm: null, protocol: "escpos", openDrawer: false, drawerPin: 2, drawerPulseMs: 50 },
    });
  });
  it("round-trips a saved printer through the form", () => {
    const p = { id: "1", name: "Bar", transport: "device" as const, host: "", port: 9100, systemName: "", devicePath: "COM3", paperMm: 80 as const, protocol: "text" as const, openDrawer: false, drawerPin: 5 as const, drawerPulseMs: 80, isDefault: false };
    expect(formFrom(p)).toMatchObject({ name: "Bar", transport: "device", devicePath: "COM3", paperMm: "80", protocol: "text", drawerPin: "5", pulse: "80" });
    expect(connectionWords(p)).toBe("Port COM3");
    expect(connectionWords({ ...p, transport: "network", host: "10.0.0.2", port: 9101 })).toBe("Network printer at 10.0.0.2:9101");
    expect(connectionWords({ ...p, transport: "system", systemName: "POS-80" })).toBe("Installed on this computer: POS-80");
  });
  it("finds the exact route and strips the IPC wrapper from errors", () => {
    const routes: PrintRoute[] = [
      { id: "a", jobKind: "kitchen", stationId: null, categoryId: null, printerId: "k" },
      { id: "b", jobKind: "kitchen", stationId: null, categoryId: "c1", printerId: "bar" },
    ];
    expect(routeChoice(routes, "kitchen")).toBe("k");
    expect(routeChoice(routes, "kitchen", null, "c1")).toBe("bar");
    expect(routeChoice(routes, "receipt")).toBe("");
    expect(plain("Error invoking remote method 'savePrinter': Error: A printer with that name already exists")).toBe("A printer with that name already exists");
  });
});
