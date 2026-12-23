import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase, printerTestJob } from "@tillbase/core";
import { createHandlers } from "../electron/handlers";
import type { TillbaseApi } from "../shared/api";

const hex = (b: ArrayLike<number>) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join(" ");

let api: TillbaseApi;
let viaSystem: { name: string; bytes: Uint8Array }[];
let viaNetwork: Uint8Array[];

beforeEach(async () => {
  viaSystem = [];
  viaNetwork = [];
  api = createHandlers(openDatabase(":memory:"), "T1", Date.now, {
    printing: {
      sendSystem: async (name, bytes) => void viaSystem.push({ name, bytes }),
      send: async (_h, _p, bytes) => void viaNetwork.push(bytes),
    },
  });
  await api.setupOwner("Boss", "1111");
  await api.updateSettings({ storeName: "Shop A", receiptWidth: 48 });
});

describe("a USB (installed) printer and the cash drawer", () => {
  it("sends the test page to the installed printer by name, with no network, and it is the same page the setup script prints", async () => {
    await api.setPrinter({ transport: "system", systemName: "POS-80" });
    expect(await api.printTestPage()).toEqual({ status: "printed" });
    expect(viaNetwork).toHaveLength(0);
    expect(viaSystem.map((x) => x.name)).toEqual(["POS-80"]);
    expect([...viaSystem[0]!.bytes]).toEqual([...printerTestJob("Shop A", { paper: 80 })]);
    expect(hex(viaSystem[0]!.bytes)).not.toContain("1b 70"); // no drawer pulse unless asked
  });

  it("pulses the drawer with the test page when asked, on the pin and for the time the owner set", async () => {
    await api.setPrinter({ transport: "system", systemName: "POS-80", drawerPin: 5, drawerPulseMs: 100 });
    await api.printTestPage(true);
    expect(hex(viaSystem[0]!.bytes)).toContain("1b 70 01 32 fa"); // ESC p, pin 5, 50 x 2 ms, wait 500 ms
    await api.setPrinter({ drawerPin: 2, drawerPulseMs: 50 });
    await api.printTestPage(true);
    expect(hex(viaSystem[1]!.bytes)).toContain("1b 70 00 19 fa");
  });

  it("the Open drawer button sends only the pulse, with the saved pin, through the installed printer", async () => {
    expect(await api.openCashDrawer()).toEqual({ status: "no_printer" });
    await api.setPrinter({ transport: "system", systemName: "POS-80", drawerPin: 5 });
    expect(await api.openCashDrawer()).toEqual({ status: "printed" });
    expect(hex(viaSystem[0]!.bytes)).toBe("1b 40 1b 70 01 19 fa");
  });

  it("a cash sale opens the drawer through the installed printer when the owner switched that on, a card sale does not", async () => {
    await api.setPrinter({ transport: "system", systemName: "POS-80", openDrawer: true, drawerPin: 5 });
    await api.openShift(0);
    const item = await api.createProduct({ name: "Item A", priceMinor: 500, taxRateBp: 0, trackStock: false });
    const sell = async (method: "cash" | "card") =>
      (await api.checkout({ lines: [{ productId: item.id, qty: 1 }], payments: [{ method, amountMinor: 500 }] })).sale;
    await api.printReceipt((await sell("cash")).id);
    await api.printReceipt((await sell("card")).id);
    expect(hex(viaSystem[0]!.bytes)).toContain("1b 70 01 19 fa");
    expect(hex(viaSystem[1]!.bytes)).not.toContain("1b 70");
  });

  it("settings: pin 2 or 5, a pulse of 20 to 500 ms, and the installed printer must be named", async () => {
    await expect(api.setPrinter({ drawerPin: 3 as unknown as 2 })).rejects.toThrow(/pin 2.*pin 5/);
    await expect(api.setPrinter({ drawerPulseMs: 5 })).rejects.toThrow(/20 and 500/);
    await expect(api.setPrinter({ drawerPulseMs: 501 })).rejects.toThrow(/20 and 500/);
    await expect(api.setPrinter({ transport: "system", systemName: " " })).rejects.toThrow(/Choose which installed printer/);
    expect(await api.getPrinter()).toMatchObject({ transport: "network", drawerPin: 2, drawerPulseMs: 50 });
  });

  it("a printer that will not answer gives a plain message and never throws", async () => {
    api = createHandlers(openDatabase(":memory:"), "T1", Date.now, { printing: { sendSystem: async () => { throw new Error("The printer \"POS-80\" would not take the receipt."); } } });
    await api.setupOwner("Boss", "1111");
    await api.setPrinter({ transport: "system", systemName: "POS-80" });
    expect(await api.printTestPage()).toEqual({ status: "failed", message: 'The printer "POS-80" would not take the receipt.' });
    expect(await api.openCashDrawer()).toMatchObject({ status: "failed" });
  });
});
