import { beforeEach, describe, expect, it } from "vitest";
import { KitchenFeed, OrderService, ProductService, StationGateway, StationService, UserService, openDatabase, type Db } from "../src/index.js";

let db: Db;
let t = Date.parse("2026-12-24T10:00:00Z");
const clock = () => t;
let orders: OrderService;
let feed: KitchenFeed;
let svc: StationService;
let gw: StationGateway;
let owner: string;
let burger: string, fries: string, cola: string;
let kitchen: string, bar: string;

beforeEach(() => {
  t = Date.parse("2026-12-24T10:00:00Z");
  db = openDatabase(":memory:");
  owner = new UserService(db).create({ name: "Owner A", pin: "1234", role: "owner" }).id;
  db.prepare("INSERT INTO categories (id, name) VALUES ('c-food', 'Category A'), ('c-drinks', 'Category B')").run();
  const p = new ProductService(db);
  burger = p.create({ name: "Item A", priceMinor: 1_000, trackStock: false, categoryId: "c-food" }).id;
  fries = p.create({ name: "Item C", priceMinor: 400, trackStock: false, categoryId: "c-food" }).id;
  cola = p.create({ name: "Item B", priceMinor: 300, trackStock: false, categoryId: "c-drinks" }).id;
  orders = new OrderService(db, "T1", () => new Date(t));
  feed = new KitchenFeed(db, () => new Date(t));
  svc = new StationService(db, clock);
  gw = new StationGateway(db, clock);
  svc.setConfig({ enabled: true, port: 8788, lan: false });
  kitchen = svc.create({ name: "Kitchen A", kind: "kitchen" }, owner).id;
  bar = svc.create({ name: "Bar A", kind: "bar" }, owner).id;
  feed.setCategories(bar, ["c-drinks"]);
});

const send = (lines: string[]) => {
  const o = orders.create({ type: "dine_in", tableLabel: "T5" });
  for (const id of lines) orders.addItem(o.id, { productId: id, qty: 1 });
  orders.sendToKitchen(o.id);
  return orders.get(o.id)!;
};
const line = (o: { items: { id: string; productId: string }[] }, product: string) => o.items.find((i) => i.productId === product)!.id;

describe("kitchen status per item", () => {
  it("a bar finishing its drinks does not mark the kitchen's food ready, and the order is ready only when every line is", () => {
    const o = send([burger, cola]);
    feed.setStatus(bar, o.id, "ready");
    expect(feed.board(bar).tickets[0]!.status).toBe("ready");
    const k = feed.board(kitchen).tickets[0]!;
    expect(k.items.map((i) => [i.name, i.status])).toEqual([["Item A", "new"], ["Item B", "ready"]]);
    expect(k.status).toBe("new");
    expect(orders.get(o.id)!.kitchenStatus).toBe("new");
    feed.setStatus(kitchen, o.id, "ready");
    expect(orders.get(o.id)!.kitchenStatus).toBe("ready");
  });

  it("marks one line only, repeats safely, and refuses lines the screen cannot see", () => {
    const o = send([burger, fries, cola]);
    const b = line(o, burger);
    feed.setItemStatus(kitchen, o.id, [b], "preparing");
    expect(feed.board(kitchen).tickets[0]!.items.map((i) => i.status)).toEqual(["preparing", "new", "new"]);
    expect(orders.get(o.id)!.kitchenStatus).toBe("new");
    expect(() => feed.setItemStatus(kitchen, o.id, [b], "preparing")).not.toThrow();
    expect(() => feed.setItemStatus(bar, o.id, [b], "ready")).toThrow(/not on this screen/);
    expect(() => feed.setItemStatus(kitchen, o.id, ["nope"], "ready")).toThrow(/not on this screen/);
    expect(() => feed.setItemStatus(kitchen, o.id, [], "ready")).toThrow();
    expect(() => feed.setItemStatus(kitchen, o.id, [b], "cooked" as never)).toThrow(/Unknown status/);
  });

  it("new items added later start as new while the rest keep their progress", () => {
    const o = send([burger]);
    feed.setStatus(kitchen, o.id, "ready");
    orders.addItem(o.id, { productId: fries, qty: 1 });
    orders.sendToKitchen(o.id);
    const items = feed.board(kitchen).tickets[0]!.items;
    expect(items.map((i) => [i.name, i.status])).toEqual([["Item A", "ready"], ["Item C", "new"]]);
    expect(orders.get(o.id)!.kitchenStatus).toBe("new");
  });

  it("bump takes a ticket off this screen only; the other screen still has its lines", () => {
    const o = send([burger, cola]);
    feed.bump(bar, o.id);
    expect(feed.board(bar).tickets).toHaveLength(0);
    expect(feed.board(kitchen).tickets).toHaveLength(1);
    expect(feed.board(kitchen).tickets[0]!.items.map((i) => i.name)).toEqual(["Item A"]);
    expect(orders.kitchen()).toHaveLength(1);
    feed.bump(kitchen, o.id);
    expect(orders.kitchen()).toHaveLength(0);
    expect(orders.get(o.id)!.kitchenStatus).toBe("served");
    expect(() => feed.bump(kitchen, o.id)).not.toThrow(); // a double tap
  });

  it("recall brings a bumped ticket back as ready, within 30 minutes and only for the screen that served it", () => {
    const o = send([burger, cola]);
    feed.bump(bar, o.id);
    expect(feed.recent(bar).tickets.map((x) => x.orderId)).toEqual([o.id]);
    expect(feed.recent(kitchen).tickets).toHaveLength(0);
    expect(() => feed.recall(kitchen, o.id)).not.toThrow(); // it is on the kitchen board already: nothing to recall, no harm
    feed.recall(bar, o.id);
    expect(feed.board(bar).tickets[0]!.items[0]).toMatchObject({ name: "Item B", status: "ready" });
    expect(feed.recent(bar).tickets).toHaveLength(0);
    feed.bump(bar, o.id);
    t += 31 * 60_000;
    expect(feed.recent(bar).tickets).toHaveLength(0);
    expect(() => feed.recall(bar, o.id)).toThrow(/cannot be recalled/);
  });

  it("a cancelled order cannot be changed or recalled", () => {
    const o = send([burger]);
    feed.bump(kitchen, o.id);
    orders.cancel(o.id, "test");
    expect(feed.recent(kitchen).tickets).toHaveLength(0);
    expect(() => feed.recall(kitchen, o.id)).toThrow();
  });

  it("splitting a bill keeps each line's progress", () => {
    const o = send([burger, cola]);
    feed.setStatus(bar, o.id, "ready");
    const r = orders.splitItems(o.id, [{ itemId: line(o, cola), qty: 1 }]);
    expect(orders.get(r.created.id)!.kitchenStatus).toBe("ready");
    expect(orders.get(o.id)!.kitchenStatus).toBe("new");
  });

  it("the change counter moves for a status change on one line", () => {
    const o = send([burger, fries]);
    const c = feed.cursor();
    feed.setItemStatus(kitchen, o.id, [line(o, burger)], "preparing");
    expect(feed.cursor()).toBeGreaterThan(c);
  });
});

describe("station gateway: item status, bump, recent, recall", () => {
  const paired = (stationId: string) => {
    const p = svc.pair(svc.createPairing(stationId, owner).code)!;
    const c = gw.handle({ op: "connect", token: p.token }, "127.0.0.1");
    if (!c.ok) throw new Error(c.message);
    return (c.data as { session: string }).session;
  };

  it("works end to end, audits each change with the station's name, and is idempotent", () => {
    const o = send([burger, cola]);
    const s = paired(bar);
    const b = gw.handle({ op: "board", session: s }, "127.0.0.1");
    const id = (b as { data: { tickets: { items: { id: string }[] }[] } }).data.tickets[0]!.items[0]!.id;
    const r1 = gw.handle({ op: "itemStatus", session: s, orderId: o.id, itemIds: [id], status: "preparing" }, "127.0.0.1"); expect(r1, JSON.stringify(r1)).toMatchObject({ ok: true });
    expect(gw.handle({ op: "bump", session: s, orderId: o.id }, "127.0.0.1")).toMatchObject({ ok: true, data: { to: "served" } });
    expect(gw.handle({ op: "bump", session: s, orderId: o.id }, "127.0.0.1")).toMatchObject({ ok: true });
    expect(gw.handle({ op: "recent", session: s }, "127.0.0.1")).toMatchObject({ ok: true });
    expect(gw.handle({ op: "recall", session: s, orderId: o.id }, "127.0.0.1")).toMatchObject({ ok: true, data: { to: "ready" } });
    const log = db.prepare("SELECT action, user_name FROM audit_log WHERE action LIKE 'kitchen.%' ORDER BY rowid").all() as { action: string; user_name: string }[];
    expect(log.map((l) => l.action)).toEqual(["kitchen.status", "kitchen.bump", "kitchen.recall"]);
    expect(log.every((l) => l.user_name === "Station: Bar A")).toBe(true);
  });

  it("refuses bad input and other kinds of station", () => {
    const o = send([burger]);
    const s = paired(kitchen);
    expect(gw.handle({ op: "itemStatus", session: s, orderId: o.id, itemIds: "x" as never, status: "ready" }, "127.0.0.1")).toMatchObject({ ok: false, code: "BAD_REQUEST" });
    expect(gw.handle({ op: "itemStatus", session: s, orderId: o.id, itemIds: ["a"], status: "x" as never }, "127.0.0.1")).toMatchObject({ ok: false, code: "BAD_REQUEST" });
    expect(gw.handle({ op: "recall", session: s, orderId: "nope" }, "127.0.0.1")).toMatchObject({ ok: false, code: "BAD_REQUEST" });
    const office = svc.create({ name: "Office A", kind: "office" }, owner).id;
    const so = paired(office);
    for (const op of ["bump", "recall"] as const) expect(gw.handle({ op, session: so, orderId: o.id }, "127.0.0.1")).toMatchObject({ ok: false, code: "FORBIDDEN" });
    expect(gw.handle({ op: "recent", session: so }, "127.0.0.1")).toMatchObject({ ok: false, code: "FORBIDDEN" });
  });
});
