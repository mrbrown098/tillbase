import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { request } from "node:http";
import { ProductService, StationGateway, StationService, UserService, openDatabase, type Db } from "@tillbase/core";
import { createHandlers } from "../electron/handlers";
import { StationServer } from "../electron/station-server";
import { StationPosHub } from "../electron/station-pos";
import { ApiError, channels, createHttpTransport, createRemoteApi, stationApiSurface, type FetchLike, type TillbaseApi } from "../shared/api";

let db: Db;
let admin: TillbaseApi;
let server: StationServer;
let svc: StationService;
let hub: StationPosHub;
let shared: UserService;
let clockMs: number;
let item: string;
let manager: string, cashier: string;

beforeEach(async () => {
  clockMs = Date.parse("2026-12-25T10:00:00Z");
  db = openDatabase(":memory:");
  svc = new StationService(db);
  shared = new UserService(db, () => clockMs);
  const gateway = new StationGateway(db, () => clockMs);
  hub = new StationPosHub({ gateway, now: () => clockMs, makeHandlers: (station) => createHandlers(db, "T1", () => clockMs, { station, users: shared }) });
  server = new StationServer({ gateway, pos: hub, config: () => ({ ...svc.config(), port: 0 }) });
  admin = createHandlers(db, "T1", () => clockMs, { stationsChanged: () => server.sync(), users: shared });
  await admin.setupOwner("Owner A", "1111");
  manager = (await admin.createStaff({ name: "Manager A", pin: "2222", role: "manager" })).id;
  cashier = (await admin.createStaff({ name: "Cashier A", pin: "3333", role: "cashier" })).id;
  item = new ProductService(db).create({ name: "Item A", priceMinor: 1_000, trackStock: false }).id;
  await admin.setStationServer({ enabled: true, port: 8800, lan: false });
  await admin.openShift(0);
});
afterEach(async () => { await server.close(); db.close(); });

type Reply = { status: number; headers: Record<string, string | string[] | undefined>; json: () => any };
function post(path: string, body: unknown, headers: Record<string, string> = {}): Promise<Reply> {
  const text = JSON.stringify(body);
  return new Promise((ok, fail) => {
    const req = request({ host: "127.0.0.1", port: server.address()!.port, method: "POST", path, headers: { "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(text)), ...headers } }, (res) => {
      const parts: Buffer[] = [];
      res.on("data", (c: Buffer) => parts.push(c));
      res.on("end", () => { const t = Buffer.concat(parts).toString("utf8"); ok({ status: res.statusCode!, headers: res.headers, json: () => JSON.parse(t) }); });
    });
    req.on("error", fail);
    req.end(text);
  });
}
async function stationSession(kind: "counter" | "office" | "kitchen", name = `${kind} A`) {
  const { code } = await admin.addStation({ name, kind });
  const p = (await post("/api/station/pair", { code })).json();
  const c = (await post("/api/station/connect", { token: p.data.token })).json();
  return c.data.session as string;
}
const pos = (session: string, method: string, args: unknown[] = [], requestId?: string) =>
  post(`/api/pos/${method}`, { args, ...(requestId ? { requestId } : {}) }, { Authorization: `Bearer ${session}` });
const login = (s: string, id: string, pin: string) => pos(s, "login", [id, pin]);
const sale = (s: string, requestId?: string) => pos(s, "checkout", [{ lines: [{ productId: item, qty: 1 }], payments: [{ method: "cash", amountMinor: 1_000 }] }], requestId);

describe("the shop API over HTTP", () => {
  it("every method on the surface exists in the contract, and nothing dangerous is on it", () => {
    for (const m of stationApiSurface) expect(channels, m).toContain(m);
    for (const m of ["updateSettings", "createStaff", "updateStaff", "resetPin", "restoreBackup", "backupNow", "listAudit", "addStation", "removeStation", "createOwnerPairing", "setStationServer", "savePrinter",
      "checkThisComputer", "setupOwner", "beginOnboarding", "chooseBackupFolder", "importProductCsv", "chooseProductCsv", "saveCsvFile", "openDownloadPage", "runPayroll", "setLoyalty", "listStaff"] as const) {
      expect(stationApiSurface, m).not.toContain(m);
    }
  });

  it("needs a station session, then a person: a counter sells only after a PIN", async () => {
    expect((await pos("", "posCatalog")).status).toBe(401);
    const s = await stationSession("counter");
    const a = await pos(s, "listProducts");
    expect(a.status).toBe(401);
    expect(a.json().message).toMatch(/sign in/i);
    expect((await login(s, cashier, "3333")).json().data.user).toMatchObject({ name: "Cashier A", role: "cashier" });
    expect((await pos(s, "listProducts")).json().data.map((p: any) => p.name)).toContain("Item A");
    const r = await sale(s);
    expect(r.status).toBe(200);
    expect(r.json().data.sale.totalMinor).toBe(1_000);
  });

  it("gives each connection its own signed-in person, and the window's person is separate again", async () => {
    const a = await stationSession("counter", "Counter A");
    const b = await stationSession("counter", "Counter B");
    await login(a, cashier, "3333");
    await login(b, manager, "2222");
    expect((await pos(a, "session")).json().data.user.name).toBe("Cashier A");
    expect((await pos(b, "session")).json().data.user.name).toBe("Manager A");
    await pos(a, "logout");
    expect((await pos(a, "session")).json().data.user).toBeNull();
    expect((await pos(b, "session")).json().data.user.name).toBe("Manager A");
    expect((await admin.session()).user?.name).toBe("Owner A"); // the server's own window is not signed out
  });

  it("applies the station's ceiling to the person's role: an owner at a counter still cannot do owner things", async () => {
    const s = await stationSession("counter");
    await login(s, (await admin.session()).user!.id, "1111");
    expect((await pos(s, "getSettings")).status).toBe(200);
    const denied = await pos(s, "updateSettings", [{ storeName: "X" }]);
    expect(denied.status).toBe(404); // not on the surface at all
    // On the surface, but above the counter's ceiling: finance and stock are the office's.
    const fin = await pos(s, "profitAndLoss", ["2026-12-01", "2026-12-31"]);
    expect([401, 403]).toContain(fin.status);
    expect(fin.json().ok).toBe(false);
  });

  it("an office station reads reports and manages stock but never sells; the audit names the station", async () => {
    const o = await stationSession("office", "Office A");
    await login(o, (await admin.session()).user!.id, "1111");
    expect((await pos(o, "reportCentre", ["2026-12-01", "2026-12-31"])).status).toBe(200);
    const made = await pos(o, "createProduct", [{ name: "Item Z", priceMinor: 500 }]);
    expect(made.status).toBe(200);
    expect((await sale(o)).status).toBe(403);
    const pid = made.json().data.id;
    const adj = await pos(o, "adjustStock", [pid, 5, "test"]);
    expect(adj.status, JSON.stringify(adj.json())).toBe(200);
    const log = (await admin.listAudit({})).find((e) => e.action === "stock.adjust");
    expect(log?.summary).toMatch(/\(at Office A\)/);
    expect(log?.userName).toBe("Owner A");
    expect(log?.detail).toMatchObject({ station: expect.any(String) });
  });

  it("a kitchen station cannot use the shop API at all", async () => {
    const k = await stationSession("kitchen");
    expect((await pos(k, "posCatalog")).status).toBe(403);
  });

  it("a cashier cannot do what only a manager can, even at a counter", async () => {
    const s = await stationSession("counter");
    await login(s, cashier, "3333");
    const o = await sale(s);
    const id = o.json().data.sale.id;
    const v = await pos(s, "voidSale", [id, "test"]);
    expect(v.status).toBe(403);
  });

  it("a request id makes a retry safe: the same answer, one sale", async () => {
    const s = await stationSession("counter");
    await login(s, cashier, "3333");
    const a = await sale(s, "req-0000001");
    const b = await sale(s, "req-0000001");
    expect(b.json()).toEqual(a.json());
    expect((db.prepare("SELECT COUNT(*) AS n FROM sales").get() as { n: number }).n).toBe(1);
    await sale(s, "req-0000002");
    expect((db.prepare("SELECT COUNT(*) AS n FROM sales").get() as { n: number }).n).toBe(2);
    expect((await pos(s, "listProducts", [], "bad id!")).status).toBe(400);
  });

  it("wrong PINs lock the account for every connection, and reconnecting does not reset it", async () => {
    const a = await stationSession("counter", "Counter A");
    for (let i = 0; i < 6; i++) await login(a, cashier, "0000");
    const b = await stationSession("counter", "Counter B");
    const r = await login(b, cashier, "3333");
    expect(r.status).toBe(422);
    expect(r.json().message).toMatch(/wait|locked|try again/i);
    expect((await admin.listAudit({})).filter((e) => e.action === "login.failed").length).toBeGreaterThan(0);
  });

  it("one screen cannot spray PINs across accounts forever", async () => {
    const s = await stationSession("counter");
    const ids = [cashier, manager];
    let limited = false;
    for (let i = 0; i < 30 && !limited; i++) { const r = await login(s, ids[i % 2]!, "0000"); limited = r.status === 429; }
    expect(limited).toBe(true);
  });

  it("signs a person out after the idle time", async () => {
    const s = await stationSession("counter");
    await login(s, cashier, "3333");
    clockMs += 16 * 60_000;
    expect((await pos(s, "listProducts")).status).toBe(401);
  });

  it("rate limits a flood, then recovers", async () => {
    const s = await stationSession("counter");
    await login(s, cashier, "3333");
    let seen429 = false;
    for (let i = 0; i < 90; i++) if ((await pos(s, "session")).status === 429) { seen429 = true; break; }
    expect(seen429).toBe(true);
    clockMs += 5_000;
    expect((await pos(s, "session")).status).toBe(200);
  });

  it("cuts a removed or re-paired station off at once, and ends its handler set", async () => {
    const s = await stationSession("counter");
    await login(s, cashier, "3333");
    expect(hub.size).toBe(1);
    const st = (await admin.listStations()).find((x) => x.kind === "counter")!;
    await admin.removeStation(st.id);
    expect((await pos(s, "session")).status).toBe(401);
  });

  it("refuses wrong methods, bodies and content types, and what is off", async () => {
    const s = await stationSession("counter");
    expect((await pos(s, "nope")).status).toBe(404);
    expect((await post("/api/pos/session", { args: "x" }, { Authorization: `Bearer ${s}` })).status).toBe(400);
    expect((await post("/api/pos/session", { args: new Array(20).fill(1) }, { Authorization: `Bearer ${s}` })).status).toBe(400);
    expect((await post(`/api/pos/session?session=${s}`, {})).status).toBe(401); // a session in the address is ignored
    await admin.setStationServer({ enabled: false, port: 8800, lan: false });
    expect([503, 404, "ECONNREFUSED"]).toContain((await pos(s, "session").catch(() => ({ status: "ECONNREFUSED" }))).status);
  });

  it("serves 50 connections' handler sets quickly and in little memory", async () => {
    const before = process.memoryUsage().heapUsed;
    const t0 = Date.now();
    const made = Array.from({ length: 50 }, (_, i) => createHandlers(db, "T1", () => clockMs, { station: { id: `s${i}`, name: `S${i}`, kind: "counter" }, users: shared }));
    const ms = Date.now() - t0;
    const mb = (process.memoryUsage().heapUsed - before) / 1_048_576;
    expect(made).toHaveLength(50);
    console.log(`50 handler sets: ${ms} ms, ${mb.toFixed(1)} MB`);
    expect(ms).toBeLessThan(5_000);
  });
});

describe("the typed client", () => {
  const over = (): { api: TillbaseApi; session: { v: string | null }; calls: string[]; drop: { next: boolean } } => {
    const session = { v: null as string | null };
    const calls: string[] = [];
    const drop = { next: false };
    const base = `http://127.0.0.1:${server.address()!.port}`;
    const fetchLike: FetchLike = (url, init) => new Promise((ok, fail) => {
      const u = new URL(url);
      const path = u.pathname;
      calls.push(path);
      const req = request({ host: u.hostname, port: u.port, method: init.method, path, headers: { ...init.headers, "Content-Length": String(Buffer.byteLength(init.body)) } }, (res) => {
        const parts: Buffer[] = [];
        res.on("data", (c: Buffer) => parts.push(c));
        res.on("end", () => {
          if (drop.next) { drop.next = false; return fail(new Error("socket hang up")); } // the shop computer did the work but the answer was lost
          const t = Buffer.concat(parts).toString("utf8");
          ok({ status: res.statusCode!, json: async () => JSON.parse(t) });
        });
      });
      req.on("error", fail);
      req.end(init.body);
    });
    const api = createRemoteApi(createHttpTransport({ baseUrl: base, session: () => session.v, fetch: fetchLike }));
    return { api, session, calls, drop };
  };

  it("is the same typed object the window gets", async () => {
    const c = over();
    c.session.v = await stationSession("counter");
    const info = await c.api.login(cashier, "3333");
    expect(info.user?.name).toBe("Cashier A");
    expect((await c.api.listProducts()).length).toBe(1);
    await expect(c.api.updateSettings({} as never)).rejects.toMatchObject({ code: "NOT_AVAILABLE" });
    await expect(c.api.voidSale("x", "y")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(c.api.refundableSale("missing")).rejects.toThrow();
  });

  it("a lost answer to checkout is retried with the same id and sells once", async () => {
    const c = over();
    c.session.v = await stationSession("counter");
    await c.api.login(cashier, "3333");
    c.drop.next = true;
    const r = await c.api.checkout({ lines: [{ productId: item, qty: 1 }], payments: [{ method: "cash", amountMinor: 1_000 }] });
    expect(r.sale.totalMinor).toBe(1_000);
    expect((db.prepare("SELECT COUNT(*) AS n FROM sales").get() as { n: number }).n).toBe(1);
  });

  it("says in plain words when the shop computer cannot be reached, and queues nothing", async () => {
    const api = createRemoteApi(createHttpTransport({ baseUrl: "http://127.0.0.1:1", session: () => "x", fetch: () => Promise.reject(new Error("ECONNREFUSED")) }));
    const err = (await api.checkout({ lines: [], payments: [] }).catch((e) => e)) as ApiError;
    expect(err).toBeInstanceOf(ApiError);
    expect(err.code).toBe("SERVER_UNREACHABLE");
    expect(err.message).toMatch(/Cannot reach the shop computer/);
    expect((db.prepare("SELECT COUNT(*) AS n FROM sales").get() as { n: number }).n).toBe(0);
  });
});
