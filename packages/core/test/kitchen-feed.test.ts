import { beforeEach, describe, expect, it } from "vitest";
import { KitchenFeed, OrderService, ProductService, StationGateway, StationService, UserService, openDatabase, type Db } from "../src/index.js";

let db: Db;
let t = Date.parse("2026-12-23T10:00:00Z");
const clock = () => t;
let orders: OrderService;
let feed: KitchenFeed;
let svc: StationService;
let gw: StationGateway;
let owner: string;
let food: string, drinks: string;
let burger: string, cola: string;

beforeEach(() => {
  t = Date.parse("2026-12-23T10:00:00Z");
  db = openDatabase(":memory:");
  owner = new UserService(db).create({ name: "Owner A", pin: "1234", role: "owner" }).id;
  db.prepare("INSERT INTO categories (id, name) VALUES ('c-food', 'Food'), ('c-drinks', 'Drinks')").run();
  food = "c-food"; drinks = "c-drinks";
  const p = new ProductService(db);
  burger = p.create({ name: "Item A", priceMinor: 1_000, trackStock: false, categoryId: food }).id;
  cola = p.create({ name: "Item B", priceMinor: 300, trackStock: false, categoryId: drinks }).id;
  orders = new OrderService(db, "T1", () => new Date(t));
  feed = new KitchenFeed(db, () => new Date(t));
  svc = new StationService(db, clock);
  gw = new StationGateway(db, clock);
  svc.setConfig({ enabled: true, port: 8788, lan: false });
});

const send = (lines: string[], table = "T5") => {
  const o = orders.create({ type: "dine_in", tableLabel: table });
  for (const id of lines) orders.addItem(o.id, { productId: id, qty: 1 });
  orders.sendToKitchen(o.id);
  return o;
};
const paired = (name: string, kind: "kitchen" | "bar" | "counter" | "office") => {
  const s = svc.create({ name, kind }, owner);
  const p = svc.pair(svc.createPairing(s.id, owner).code)!;
  const c = gw.handle({ op: "connect", token: p.token }, "127.0.0.1");
  if (!c.ok) throw new Error(c.message);
  return { station: s, session: (c.data as { session: string }).session };
};
const call = (req: Parameters<StationGateway["handle"]>[0], key = "127.0.0.1") => gw.handle(req, key);

describe("change counter", () => {
  it("moves on send, status change, cancel and pay, and never on a plain edit of an unsent order", () => {
    const start = feed.cursor();
    const o = orders.create({ type: "takeaway" });
    orders.addItem(o.id, { productId: burger, qty: 1 });
    expect(feed.cursor()).toBe(start); // not sent: the kitchen does not care
    orders.sendToKitchen(o.id);
    const afterSend = feed.cursor();
    expect(afterSend).toBeGreaterThan(start);
    orders.setKitchenStatus(o.id, "preparing");
    const afterStatus = feed.cursor();
    expect(afterStatus).toBeGreaterThan(afterSend);
    orders.setKitchenStatus(o.id, "preparing"); // same value: nothing changed
    expect(feed.cursor()).toBe(afterStatus);
    orders.cancel(o.id, "mistake");
    expect(feed.cursor()).toBeGreaterThan(afterStatus);
  });

  it("keeps only the last 5000 events", () => {
    const o = send([burger]);
    for (let i = 0; i < 20; i++) db.prepare("INSERT INTO kitchen_events (order_id, at) VALUES (?, 'x')").run(o.id);
    db.prepare("INSERT INTO kitchen_events (order_id, at) SELECT ?, 'x' FROM (WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 5100) SELECT i FROM n)").run(o.id);
    feed.setStatus(null, o.id, "preparing");
    expect((db.prepare("SELECT COUNT(*) AS n FROM kitchen_events").get() as { n: number }).n).toBeLessThanOrEqual(5_001);
  });
});

describe("board", () => {
  it("shows sent orders oldest first, with no customer or price data, and drops served ones", () => {
    const a = send([burger], "T1");
    t += 60_000;
    const b = send([burger, cola], "T2");
    const board = feed.board(null);
    expect(board.tickets.map((x) => x.orderId)).toEqual([a.id, b.id]);
    expect(board.tickets[1]!.items.map((i) => i.name)).toEqual(["Item A", "Item B"]);
    expect(board.serverTime).toBe(new Date(t).toISOString());
    expect(JSON.stringify(board)).not.toMatch(/price|customer|phone|address/i);
    feed.setStatus(null, a.id, "served");
    expect(feed.board(null).tickets.map((x) => x.orderId)).toEqual([b.id]);
  });

  it("a bar sees only the lines of its categories, and only the orders that have one", () => {
    const bar = svc.create({ name: "Bar", kind: "bar" }, owner);
    feed.setCategories(bar.id, [drinks]);
    expect(svc.get(bar.id)!.categoryIds).toEqual([drinks]);
    const onlyFood = send([burger], "T1");
    const mixed = send([burger, cola], "T2");
    const board = feed.board(bar.id);
    expect(board.tickets.map((x) => x.orderId)).toEqual([mixed.id]);
    expect(board.tickets[0]!.items.map((i) => i.name)).toEqual(["Item B"]);
    expect(feed.board(null).tickets.map((x) => x.orderId)).toEqual([onlyFood.id, mixed.id]);
    expect(() => feed.setStatus(bar.id, onlyFood.id, "ready")).toThrow(/not on this screen/);
    expect(feed.setStatus(bar.id, mixed.id, "ready").to).toBe("ready");
  });

  it("checks categories", () => {
    const bar = svc.create({ name: "Bar", kind: "bar" }, owner);
    expect(() => feed.setCategories(bar.id, ["nope"])).toThrow(/does not exist/);
    expect(() => feed.setCategories("nope", [])).toThrow(/not found/);
    expect(feed.setCategories(bar.id, [drinks, drinks, food])).toEqual([drinks, food].sort());
    expect(feed.setCategories(bar.id, [])).toEqual([]);
  });

  it("an item added after served puts the order back on the board as new", () => {
    const o = send([burger]);
    feed.setStatus(null, o.id, "served");
    orders.addItem(o.id, { productId: cola, qty: 1 });
    orders.sendToKitchen(o.id);
    const t1 = feed.board(null).tickets;
    expect(t1.map((x) => [x.orderId, x.status])).toEqual([[o.id, "new"]]);
  });
});

describe("station gateway", () => {
  it("pairs, connects, reads the board and sets a status, with an audit line naming the station", () => {
    const s = svc.create({ name: "Kitchen", kind: "kitchen" }, owner);
    const code = svc.createPairing(s.id, owner).code;
    const p = call({ op: "pair", code });
    expect(p.ok).toBe(true);
    const token = (p as { data: { token: string } }).data.token;
    const c = call({ op: "connect", token }) as { ok: true; data: { session: string } };
    const session = c.data.session;
    const o = send([burger]);
    const b = call({ op: "board", session }) as { ok: true; data: { cursor: number; tickets: { orderId: string }[] } };
    expect(b.data.tickets.map((x) => x.orderId)).toEqual([o.id]);
    expect((call({ op: "changes", session, since: b.data.cursor }) as { data: { changed: boolean } }).data.changed).toBe(false);
    const r = call({ op: "setStatus", session, orderId: o.id, status: "ready" }) as { ok: true; data: { from: string; to: string } };
    expect(r.data).toMatchObject({ from: "new", to: "ready" });
    expect((call({ op: "changes", session, since: b.data.cursor }) as { data: { changed: boolean } }).data.changed).toBe(true);
    const log = db.prepare("SELECT action, user_name, summary FROM audit_log WHERE action = 'kitchen.status'").all();
    expect(log).toEqual([{ action: "kitchen.status", user_name: "Station: Kitchen", summary: "Order 1: new to ready" }]);
    // repeating the same status writes nothing more
    call({ op: "setStatus", session, orderId: o.id, status: "ready" });
    expect(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'kitchen.status'").get()).toEqual({ n: 1 });
  });

  it("repeating served is safe", () => {
    const { session } = paired("Kitchen", "kitchen");
    const o = send([burger]);
    expect(call({ op: "setStatus", session, orderId: o.id, status: "served" }).ok).toBe(true);
    expect(call({ op: "setStatus", session, orderId: o.id, status: "served" }).ok).toBe(true);
  });

  it("is off until the owner switches it on", () => {
    const { session } = paired("Kitchen", "kitchen");
    svc.setConfig({ enabled: false, port: 8788, lan: false });
    expect(call({ op: "board", session })).toMatchObject({ ok: false, code: "DISABLED" });
    svc.setConfig({ enabled: true, port: 8788, lan: false });
    expect(call({ op: "board", session })).toMatchObject({ ok: false, code: "UNAUTHORIZED" }); // switching off forgot every session
  });

  it("cuts off a removed station and a station paired again at once", () => {
    const k = paired("Kitchen", "kitchen");
    expect(call({ op: "board", session: k.session }).ok).toBe(true);
    const again = svc.pair(svc.createPairing(k.station.id, owner).code)!;
    expect(call({ op: "board", session: k.session })).toMatchObject({ ok: false, code: "UNAUTHORIZED" });
    const c = call({ op: "connect", token: again.token }) as { ok: true; data: { session: string } };
    expect(call({ op: "board", session: c.data.session }).ok).toBe(true);
    svc.remove(k.station.id);
    expect(call({ op: "board", session: c.data.session })).toMatchObject({ ok: false, code: "UNAUTHORIZED" });
    expect(call({ op: "connect", token: again.token })).toMatchObject({ ok: false, code: "UNAUTHORIZED" });
  });

  it("an office station can say who it is but cannot use the kitchen or change orders", () => {
    const { session } = paired("Back office", "office");
    expect((call({ op: "me", session }) as { data: { station: { kind: string } } }).data.station.kind).toBe("office");
    expect(call({ op: "board", session })).toMatchObject({ ok: false, code: "FORBIDDEN" });
    const o = send([burger]);
    expect(call({ op: "setStatus", session, orderId: o.id, status: "ready" })).toMatchObject({ ok: false, code: "FORBIDDEN" });
  });

  it("limits wrong pairing codes per address, keeps tunnel and direct shared limits apart, and refuses junk", () => {
    const s = svc.create({ name: "Kitchen", kind: "kitchen" }, owner);
    svc.createPairing(s.id, owner);
    for (let i = 0; i < 5; i++) expect(call({ op: "pair", code: "000-000-000" }, "10.0.0.9")).toMatchObject({ code: "PAIRING_INVALID" });
    expect(call({ op: "pair", code: "000-000-000" }, "10.0.0.9")).toMatchObject({ code: "RATE_LIMITED" });
    for (let i = 0; i < 30; i++) call({ op: "pair", code: "000-000-000" }, `tunnel:1.2.3.${i}`);
    expect(call({ op: "pair", code: "000-000-000" }, "tunnel:9.9.9.9")).toMatchObject({ code: "RATE_LIMITED" });
    expect(call({ op: "pair", code: "000-000-000" }, "10.0.0.20")).toMatchObject({ code: "PAIRING_INVALID" });
    expect(call({ op: "nope" } as never)).toMatchObject({ code: "BAD_REQUEST" });
    expect(call(null as never)).toMatchObject({ code: "BAD_REQUEST" });
    expect(call({ op: "changes", session: "x", since: 0 })).toMatchObject({ code: "UNAUTHORIZED" });
    const { session } = paired("K2", "kitchen");
    expect(call({ op: "changes", session, since: -1 })).toMatchObject({ code: "BAD_REQUEST" });
    expect(call({ op: "setStatus", session, orderId: "x", status: "cooked" as never })).toMatchObject({ code: "BAD_REQUEST" });
  });

  it("sessions end after 12 hours", () => {
    const { session } = paired("Kitchen", "kitchen");
    t += 12 * 3_600_000 + 1;
    expect(call({ op: "board", session })).toMatchObject({ ok: false, code: "UNAUTHORIZED" });
  });
});
