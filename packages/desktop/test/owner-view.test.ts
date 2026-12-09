import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openDatabase, type Db, type OwnerViewResult } from "@tillbase/core";
import { createHandlers } from "../electron/handlers";
import { createOwnerViewGateway } from "../electron/owner-view";
import type { TillbaseApi } from "../shared/api";

let db: Db;
let api: TillbaseApi;
let t: number;
const clock = () => t;
const gw = () => createOwnerViewGateway(db, clock);

// Sales and shifts stamp the real clock, so the whole test runs on a frozen Date (timers stay real).
afterEach(() => { vi.useRealTimers(); });
beforeEach(async () => {
  t = new Date(2026, 11, 8, 12, 0).getTime();
  vi.useFakeTimers({ toFake: ["Date"], now: t });
  db = openDatabase(":memory:");
  api = createHandlers(db, "T1", clock);
  await api.setupOwner("Boss", "1111");
  await api.openShift(10_000);
});

type Ok<T> = Extract<OwnerViewResult<T>, { ok: true }>["data"];
const data = <T>(r: OwnerViewResult): T => { expect(r.ok).toBe(true); return (r as { data: Ok<T> }).data as T; };
const code = (r: OwnerViewResult) => (r.ok ? "OK" : r.code);

/** Enable, pair a phone and sign it in. */
async function phone(g = gw(), name = "Phone A") {
  await api.setOwnerView(true);
  const { code: c } = await api.createOwnerPairing();
  const { deviceToken } = data<{ deviceToken: string }>(g.handle({ op: "pair", code: c, deviceName: name }, "10.0.0.5"));
  const { session } = data<{ session: string }>(g.handle({ op: "signIn", deviceToken }, "10.0.0.5"));
  return { g, deviceToken, session };
}
async function sell() {
  const p = await api.createProduct({ name: "Item A", priceMinor: 500, taxRateBp: 1_000, trackStock: false });
  return api.checkout({ lines: [{ productId: p.id, qty: 2 }], payments: [{ method: "cash", amountMinor: 1_100 }] });
}

describe("owner phone view: off by default", () => {
  it("refuses everything until an owner switches it on, and cannot make a code", async () => {
    expect((await api.getOwnerView()).enabled).toBe(false);
    expect(code(gw().handle({ op: "pair", code: "123-456-789" }, "c"))).toBe("DISABLED");
    expect(code(gw().handle({ op: "salesToday", session: "x" }, "c"))).toBe("DISABLED");
    await expect(api.createOwnerPairing()).rejects.toThrow(/on first/);
  });
  it("only an owner can manage it", async () => {
    await api.createStaff({ name: "Mo", pin: "3333", role: "manager" });
    const mo = (await api.loginUsers()).find((u) => u.name === "Mo")!;
    await api.logout();
    await api.login(mo.id, "3333");
    for (const f of [() => api.getOwnerView(), () => api.setOwnerView(true), () => api.createOwnerPairing(), () => api.revokeOwnerDevice("x")]) await expect(f()).rejects.toThrow(/permission/);
  });
});

describe("pairing and sessions", () => {
  it("a code works once, expires in 5 minutes, and is burned after 5 wrong tries", async () => {
    const g = gw();
    await api.setOwnerView(true);
    const { code: c } = await api.createOwnerPairing();
    expect(c).toMatch(/^\d{3}-\d{3}-\d{3}$/);
    expect(code(g.handle({ op: "pair", code: c }, "a"))).toBe("OK");
    expect(code(g.handle({ op: "pair", code: c }, "a"))).toBe("PAIRING_INVALID"); // used
    const second = (await api.createOwnerPairing()).code;
    t += 5 * 60_000 + 1;
    expect(code(g.handle({ op: "pair", code: second }, "b"))).toBe("PAIRING_INVALID"); // expired
    const third = (await api.createOwnerPairing()).code;
    for (let i = 0; i < 5; i++) g.handle({ op: "pair", code: "000-000-00" + (i % 10) }, `k${i}`);
    expect(code(g.handle({ op: "pair", code: third }, "z"))).toBe("PAIRING_INVALID"); // burned
  });
  it("the database keeps no code or secret in the clear", async () => {
    const { deviceToken } = await phone();
    const secret = deviceToken.split(".")[2]!;
    const dump = JSON.stringify([db.prepare("SELECT * FROM owner_view_devices").all(), db.prepare("SELECT * FROM owner_view_pairings").all(), db.prepare("SELECT * FROM audit_log").all()]);
    expect(dump).not.toContain(secret);
  });
  it("a session lasts 8 hours; signing out, removing the phone or switching off ends it at once", async () => {
    const { g, session, deviceToken } = await phone();
    expect(code(g.handle({ op: "salesToday", session }, "c"))).toBe("OK");
    t += 8 * 3_600_000 + 1;
    expect(code(g.handle({ op: "salesToday", session }, "c"))).toBe("UNAUTHORIZED");
    const s2 = data<{ session: string }>(g.handle({ op: "signIn", deviceToken }, "c")).session;
    g.handle({ op: "signOut", session: s2 }, "c");
    expect(code(g.handle({ op: "salesToday", session: s2 }, "c"))).toBe("UNAUTHORIZED");
    const s3 = data<{ session: string }>(g.handle({ op: "signIn", deviceToken }, "c")).session;
    const dev = (await api.getOwnerView()).devices[0]!;
    await api.revokeOwnerDevice(dev.id);
    expect(code(g.handle({ op: "salesToday", session: s3 }, "c"))).toBe("UNAUTHORIZED");
    expect(code(g.handle({ op: "signIn", deviceToken }, "c"))).toBe("UNAUTHORIZED");
    const again = await phone(g, "Phone B");
    await api.setOwnerView(false);
    expect(code(g.handle({ op: "salesToday", session: again.session }, "c"))).toBe("DISABLED");
    await api.setOwnerView(true);
    expect(code(g.handle({ op: "salesToday", session: again.session }, "c"))).toBe("UNAUTHORIZED"); // sessions were dropped
  });
  it("garbage and forged credentials are refused the same way", async () => {
    const { g, deviceToken } = await phone();
    const forged = deviceToken.replace(/.$/, (c) => (c === "A" ? "B" : "A"));
    for (const tok of ["", "nope", forged, "tbov1.00000000-0000-0000-0000-000000000000.aaaaaaaaaaaaaaaaaaaaaaaa"]) {
      const r = g.handle({ op: "signIn", deviceToken: tok }, "evil");
      expect(r).toMatchObject({ ok: false, code: "UNAUTHORIZED" });
    }
    expect(code(g.handle(null as never, "c"))).toBe("BAD_REQUEST");
    expect(code(g.handle({ op: "drop tables" } as never, "c"))).toBe("BAD_REQUEST");
  });
  it("limits phones to 10", async () => {
    await api.setOwnerView(true);
    for (let i = 0; i < 10; i++) {
      const { code: c } = await api.createOwnerPairing();
      gw().handle({ op: "pair", code: c, deviceName: `P${i}` }, "a");
    }
    await expect(api.createOwnerPairing()).rejects.toThrow(/At most 10/);
  });
});

describe("rate limits and audit", () => {
  it("locks a client after 5 failures for 15 minutes, then lets it try again; other clients are not affected", async () => {
    const { g } = await phone();
    for (let i = 0; i < 5; i++) expect(code(g.handle({ op: "signIn", deviceToken: "bad" }, "evil"))).toBe("UNAUTHORIZED");
    const r = g.handle({ op: "signIn", deviceToken: "bad" }, "evil");
    expect(r).toMatchObject({ ok: false, code: "RATE_LIMITED" });
    expect((r as { retryAfterSec: number }).retryAfterSec).toBeGreaterThan(800);
    expect(code(g.handle({ op: "signIn", deviceToken: "bad" }, "other"))).toBe("UNAUTHORIZED");
    t += 15 * 60_000 + 1000;
    expect(code(g.handle({ op: "signIn", deviceToken: "bad" }, "evil"))).toBe("UNAUTHORIZED");
  });
  it("many clients together trip the overall limit", async () => {
    const { g, deviceToken } = await phone();
    // Well-formed but wrong, so each try does the real (slow) hash check.
    const wrong = deviceToken.replace(/.$/, (c) => (c === "A" ? "B" : "A"));
    for (let i = 0; i < 30; i++) g.handle({ op: "signIn", deviceToken: wrong }, `ip${i}`);
    expect(code(g.handle({ op: "signIn", deviceToken }, "fresh"))).toBe("RATE_LIMITED");
  }, 60_000);
  it("audits enable, code, pairing, sign-in, each read and removal; failed guesses at most once a minute per client", async () => {
    const { g, session } = await phone();
    g.handle({ op: "salesToday", session }, "c");
    for (let i = 0; i < 4; i++) g.handle({ op: "signIn", deviceToken: "bad" }, "evil");
    const dev = (await api.getOwnerView()).devices[0]!;
    await api.revokeOwnerDevice(dev.id);
    const acts = (await api.listAudit({})).map((e) => e.action).filter((a) => a.startsWith("ownerview.")).reverse();
    expect(acts).toEqual(["ownerview.enable", "ownerview.code", "ownerview.pair", "ownerview.signin", "ownerview.read", "ownerview.denied", "ownerview.revoke"]);
  });
});

describe("what the phone can read", () => {
  it("today's sales, day close, top items and low stock, as integer minor units, read-only", async () => {
    const { g, session } = await phone();
    await sell();
    const low = await api.createProduct({ name: "Ingredient A", priceMinor: 0, trackStock: true, reorderLevel: 5 } as never);
    const before = ["sales", "sale_items", "payments", "stock_movements", "products", "shifts", "users", "refunds"].map((tb) => db.prepare(`SELECT * FROM ${tb}`).all());
    const today = data<{ salesCount: number; billedMinor: number; netTakingsMinor: number; receivedByMethod: { cash: number }; date: string }>(g.handle({ op: "salesToday", session }, "c"));
    expect(today).toMatchObject({ date: "2026-12-08", salesCount: 1, billedMinor: 1_100, netTakingsMinor: 1_100 });
    expect(today.receivedByMethod.cash).toBe(1_100);
    const close = data<{ shifts: { userName: string; expectedCashMinor: number }[]; cash: { expectedMinor: number } }>(g.handle({ op: "dayClose", session }, "c"));
    expect(close.shifts[0]).toMatchObject({ userName: "Boss", expectedCashMinor: 11_100 });
    expect(close.cash.expectedMinor).toBe(11_100);
    expect(JSON.stringify(close)).not.toMatch(/profit|cogs/i);
    const top = data<{ items: { name: string; qty: number; totalMinor: number }[] }>(g.handle({ op: "topItems", session, limit: 3 }, "c"));
    expect(top.items).toEqual([{ name: "Item A", qty: 2, totalMinor: 1_100 }]);
    const ls = data<{ items: { name: string }[] }>(g.handle({ op: "lowStock", session }, "c"));
    expect(ls.items.map((x) => x.name)).toContain(low.name);
    expect(["sales", "sale_items", "payments", "stock_movements", "products", "shifts", "users", "refunds"].map((tb) => db.prepare(`SELECT * FROM ${tb}`).all())).toEqual(before);
    expect(code(g.handle({ op: "dayClose", session, date: "not a date" }, "c"))).toBe("BAD_REQUEST");
    expect(code(g.handle({ op: "dayClose", session, date: "2026-12-01" }, "c"))).toBe("OK");
  });
  it("a session cannot be used from a different request type to change anything: no write operation exists", async () => {
    const { g, session } = await phone();
    for (const op of ["checkout", "voidSale", "setOwnerView", "createOwnerPairing", "revokeOwnerDevice", "adjustStock"]) expect(code(g.handle({ op, session } as never, "c"))).toBe("BAD_REQUEST");
  });
});
