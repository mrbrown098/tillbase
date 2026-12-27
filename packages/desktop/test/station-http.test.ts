import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { request, type IncomingMessage } from "node:http";
import { OrderService, ProductService, StationGateway, StationService, openDatabase, type Db } from "@tillbase/core";
import { createHandlers } from "../electron/handlers";
import { StationServer } from "../electron/station-server";
import { stationPage } from "../electron/station-page";
import type { TillbaseApi } from "../shared/api";

let db: Db;
let api: TillbaseApi;
let server: StationServer;
let svc: StationService;
let orders: OrderService;
let burger: string;
let tunnel: string | null;

beforeEach(async () => {
  db = openDatabase(":memory:");
  svc = new StationService(db);
  tunnel = null;
  server = new StationServer({
    gateway: new StationGateway(db),
    // Port 0: the system picks a free one, so tests never clash. (The real setting is 1024 to 65535.)
    config: () => ({ ...svc.config(), port: 0, tunnelHost: tunnel }),
  });
  api = createHandlers(db, "T1", Date.now, { stationsChanged: () => server.sync(), stationServerState: () => ({ listening: server.address(), problem: server.problem() }) });
  await api.setupOwner("Boss", "1111");
  burger = new ProductService(db).create({ name: "Item A", priceMinor: 1_000, trackStock: false }).id;
  orders = new OrderService(db, "T1");
});
afterEach(async () => { await server.close(); db.close(); });

type Reply = { status: number; headers: Record<string, string | string[] | undefined>; text: string; json: () => any };
function http(method: string, path: string, opts: { body?: string; headers?: Record<string, string> } = {}): Promise<Reply> {
  return new Promise((ok, fail) => {
    const req = request({ host: "127.0.0.1", port: server.address()!.port, method, path, headers: { ...(opts.body !== undefined ? { "Content-Length": String(Buffer.byteLength(opts.body)) } : {}), ...opts.headers } }, (res) => {
      const parts: Buffer[] = [];
      res.on("data", (c: Buffer) => parts.push(c));
      res.on("end", () => { const text = Buffer.concat(parts).toString("utf8"); ok({ status: res.statusCode!, headers: res.headers, text, json: () => JSON.parse(text) }); });
    });
    req.on("error", fail);
    if (opts.body !== undefined) req.write(opts.body);
    req.end();
  });
}
const post = (op: string, body: unknown, headers: Record<string, string> = {}) => http("POST", `/api/station/${op}`, { body: JSON.stringify(body), headers: { "Content-Type": "application/json", ...headers } });
const bearer = (s: string) => ({ Authorization: `Bearer ${s}` });

async function on() { await api.setStationServer({ enabled: true, port: 8800, lan: false }); }
async function kitchenSession() {
  const { code } = await api.addStation({ name: "Kitchen", kind: "kitchen" });
  const p = (await post("pair", { code })).json();
  const c = (await post("connect", { token: p.data.token })).json();
  return { token: p.data.token as string, session: c.data.session as string };
}
const sent = () => { const o = orders.create({ type: "dine_in", tableLabel: "T5" }); orders.addItem(o.id, { productId: burger, qty: 2 }); orders.sendToKitchen(o.id); return o; };

describe("station settings API", () => {
  it("is off until switched on, then listens and reports it; changes are audited", async () => {
    expect(server.address()).toBeNull();
    expect((await api.getStationServer())).toMatchObject({ enabled: false, port: 8788, lan: false, tunnelHost: null });
    await on();
    // the real port is 8800 in the settings; the test server uses port 0
    expect(server.address()).not.toBeNull();
    expect((await api.getStationServer())).toMatchObject({ enabled: true, listening: true });
    await api.setStationServer({ enabled: false, port: 8800, lan: false });
    expect(server.address()).toBeNull();
    const log = (await api.listAudit({})).filter((e) => e.action === "station.settings");
    expect(log.length).toBe(2);
  });

  it("refuses the phone view's port and a bad port", async () => {
    await expect(api.setStationServer({ enabled: true, port: 8787, lan: false })).rejects.toThrow(/phone view already uses/);
    await expect(api.setStationServer({ enabled: true, port: 80, lan: false })).rejects.toThrow(/1024/);
    await expect(api.setStationServer({ enabled: true, port: 8800, lan: false, tunnelHost: "not a host!" })).rejects.toThrow();
  });

  it("limits kitchen and bar screens to categories, owner only, audited", async () => {
    db.prepare("INSERT INTO categories (id, name) VALUES ('c1', 'Drinks')").run();
    const { station } = await api.addStation({ name: "Bar", kind: "bar" });
    const counter = await api.addStation({ name: "Counter 2", kind: "counter" });
    expect((await api.setStationCategories(station.id, ["c1"])).categoryIds).toEqual(["c1"]);
    await expect(api.setStationCategories(counter.station.id, ["c1"])).rejects.toThrow(/Only kitchen and bar/);
    await expect(api.setStationCategories(station.id, ["zzz"])).rejects.toThrow(/does not exist/);
    expect((await api.listAudit({})).some((e) => e.action === "station.categories")).toBe(true);
    await api.logout();
    await expect(api.getStationServer()).rejects.toThrow();
  });
});

describe("station HTTP", () => {
  it("serves the built-in kitchen page with strict headers, and nothing is reachable while off", async () => {
    await on();
    const r = await http("GET", "/");
    expect(r.status).toBe(200);
    expect(r.text).toContain("/station.js");
    expect(r.headers["content-security-policy"]).toMatch(/script-src 'self'/);
    expect(r.headers["access-control-allow-origin"]).toBeUndefined();
    expect(stationPage["/station.js"]!.body).not.toMatch(/innerHTML|eval\(|document\.write/);
    expect((await http("GET", "/station.js")).headers["content-type"]).toMatch(/javascript/);
    expect((await http("GET", "/../secret")).status).toBe(404);
    // switching off in settings is enforced by the gateway too
    await api.setStationServer({ enabled: false, port: 8800, lan: false });
    expect(server.address()).toBeNull();
  });

  it("pairs with the code, connects, sees the board, and sets a status with the session in the header", async () => {
    await on();
    const { session } = await kitchenSession();
    const o = sent();
    const b = await post("board", {}, bearer(session));
    expect(b.status).toBe(200);
    expect(b.json().data.tickets).toMatchObject([{ orderId: o.id, token: 1, status: "new", tableLabel: "T5", items: [{ name: "Item A", qty: 2 }] }]);
    const r = await post("setStatus", { orderId: o.id, status: "preparing" }, bearer(session));
    expect(r.json().data).toMatchObject({ from: "new", to: "preparing" });
    expect((await post("changes", { since: b.json().data.cursor }, bearer(session))).json().data.changed).toBe(true);
    expect((await api.listStations())[0]).toMatchObject({ name: "Kitchen", status: "paired" });
  });

  it("marks one line, bumps a ticket, lists it as recent and recalls it over HTTP", async () => {
    await on();
    const { session } = await kitchenSession();
    const o = sent();
    const b = (await post("board", {}, bearer(session))).json().data;
    const lineId = b.tickets[0].items[0].id;
    expect(b.tickets[0].items[0].status).toBe("new");
    expect((await post("itemStatus", { orderId: o.id, itemIds: [lineId], status: "ready" }, bearer(session))).json().data).toMatchObject({ to: "ready" });
    expect((await post("bump", { orderId: o.id }, bearer(session))).json().data).toMatchObject({ to: "served" });
    expect((await post("board", {}, bearer(session))).json().data.tickets).toHaveLength(0);
    expect((await post("recent", {}, bearer(session))).json().data.tickets).toMatchObject([{ orderId: o.id }]);
    expect((await post("recall", { orderId: o.id }, bearer(session))).json().data).toMatchObject({ to: "ready" });
    expect((await post("recall", { orderId: o.id }, bearer(session))).status).toBeLessThan(500);
    expect((await post("bump", { orderId: o.id })).status).toBe(401); // no session, no change
  });

  it("a session in the request body is ignored: only the header counts", async () => {
    await on();
    const { session } = await kitchenSession();
    expect((await post("board", { session })).status).toBe(401);
  });

  it("refuses wrong codes with a lock-out, bad requests, other origins, and big bodies", async () => {
    await on();
    await api.addStation({ name: "Kitchen", kind: "kitchen" });
    for (let i = 0; i < 5; i++) expect((await post("pair", { code: "000-000-000" })).status).toBe(401);
    expect((await post("pair", { code: "000-000-000" })).status).toBe(429);
    expect((await http("POST", "/api/station/board", { body: "{}" })).status).toBe(415);
    expect((await http("GET", "/api/station/board")).status).toBe(405);
    expect((await post("nope", {})).status).toBe(404);
    expect((await http("POST", "/api/station/pair", { body: "[1]", headers: { "Content-Type": "application/json" } })).status).toBe(400);
    expect((await post("pair", { code: "x".repeat(5000) })).status).toBe(413);
    expect((await post("pair", {}, { Origin: "https://evil.example" })).status).toBe(403);
    expect((await http("OPTIONS", "/api/station/pair")).status).toBe(405);
  });

  it("removing a station cuts the screen off on its next request", async () => {
    await on();
    const { session } = await kitchenSession();
    const id = (await api.listStations())[0]!.id;
    await api.removeStation(id);
    expect((await post("board", {}, bearer(session))).status).toBe(401);
  });

  it("an office station gets 403 on the kitchen API", async () => {
    await on();
    const { code } = await api.addStation({ name: "Back office", kind: "office" });
    const p = (await post("pair", { code })).json();
    const c = (await post("connect", { token: p.data.token })).json();
    expect((await post("me", {}, bearer(c.data.session))).status).toBe(200);
    expect((await post("board", {}, bearer(c.data.session))).status).toBe(403);
  });

  it("tunnel mode: forwarded headers are read only from this computer and only when a tunnel host is set", async () => {
    await on();
    const hdr = { "X-Forwarded-For": "203.0.113.7", "X-Forwarded-Host": "shop.example.com", "X-Forwarded-Proto": "https" };
    tunnel = null;
    // off: the headers mean nothing, the request is an ordinary local one
    expect((await post("pair", { code: "000-000-000" }, hdr)).status).toBe(401);
    tunnel = "shop.example.com";
    expect((await post("pair", { code: "000-000-000" }, hdr)).status).toBe(401);
    expect((await post("pair", { code: "000-000-000" }, { ...hdr, "X-Forwarded-Host": "evil.example" })).status).toBe(421);
    expect((await post("pair", { code: "000-000-000" }, { ...hdr, "X-Forwarded-Proto": "http" })).status).toBe(403);
    expect((await post("pair", {}, { ...hdr, Origin: "https://evil.example" })).status).toBe(403);
  });
});

describe("live stream", () => {
  function open(session: string): Promise<{ res: IncomingMessage; chunks: string[]; close: () => void }> {
    return new Promise((ok, fail) => {
      const req = request({ host: "127.0.0.1", port: server.address()!.port, method: "GET", path: "/api/station/events", headers: bearer(session) }, (res) => {
        const chunks: string[] = [];
        res.setEncoding("utf8");
        res.on("data", (c: string) => chunks.push(c));
        ok({ res, chunks, close: () => req.destroy() });
      });
      req.on("error", (e) => { if ((e as NodeJS.ErrnoException).code !== "ECONNRESET") fail(e); });
      req.end();
    });
  }
  const until = async (fn: () => boolean, ms = 4000) => { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > ms) throw new Error("timed out"); await new Promise((r) => setTimeout(r, 50)); } };

  it("sends the cursor at once and again when the board changes, and says when the station is removed", async () => {
    await on();
    const { session } = await kitchenSession();
    const s = await open(session);
    expect(s.res.statusCode).toBe(200);
    expect(s.res.headers["content-type"]).toMatch(/text\/event-stream/);
    await until(() => s.chunks.join("").includes("event: cursor"));
    const before = s.chunks.join("").split("event: cursor").length;
    sent();
    await until(() => s.chunks.join("").split("event: cursor").length > before);
    expect(server.streamCount()).toBe(1);
    await api.removeStation((await api.listStations())[0]!.id);
    await until(() => s.chunks.join("").includes("event: end"));
    await until(() => server.streamCount() === 0);
    s.close();
  }, 15_000);

  it("refuses a stream without a valid session, and closes streams when the server stops", async () => {
    await on();
    const bad = await new Promise<number>((ok, fail) => { const r = request({ host: "127.0.0.1", port: server.address()!.port, path: "/api/station/events", headers: bearer("nope") }, (res) => { res.resume(); ok(res.statusCode!); }); r.on("error", fail); r.end(); });
    expect(bad).toBe(401);
    const { session } = await kitchenSession();
    const s = await open(session);
    await until(() => server.streamCount() === 1);
    await api.setStationServer({ enabled: false, port: 8800, lan: false });
    await until(() => server.streamCount() === 0);
    s.close();
  }, 15_000);
});
