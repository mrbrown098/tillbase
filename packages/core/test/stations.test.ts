import { beforeEach, describe, expect, it } from "vitest";
import { StationService, UserService, openDatabase, stationAllows, stationCeiling, stationScreens, type Db } from "../src/index.js";

let db: Db;
let t = Date.parse("2026-12-23T10:00:00Z");
let svc: StationService;
let ownerId: string;
const clock = () => t;
beforeEach(() => {
  t = Date.parse("2026-12-23T10:00:00Z");
  db = openDatabase(":memory:");
  ownerId = new UserService(db).create({ name: "Owner A", pin: "1234", role: "owner" }).id;
  svc = new StationService(db, clock);
});

describe("stations", () => {
  it("adds a station, which waits until it is paired", () => {
    const s = svc.create({ name: "  Counter   2 ", kind: "counter" }, ownerId);
    expect(s).toMatchObject({ name: "Counter 2", kind: "counter", status: "waiting", pairedAt: null });
    expect(s.screens).toContain("checkout");
    expect(svc.list().map((x) => x.name)).toEqual(["Counter 2"]);
  });

  it("checks names and kinds", () => {
    svc.create({ name: "Kitchen", kind: "kitchen" }, ownerId);
    expect(() => svc.create({ name: "kitchen", kind: "bar" }, ownerId)).toThrow(/already exists/);
    expect(() => svc.create({ name: "", kind: "bar" }, ownerId)).toThrow(/name/);
    expect(() => svc.create({ name: "x".repeat(61), kind: "bar" }, ownerId)).toThrow(/name/);
    expect(() => svc.create({ name: "Phone", kind: "owner_phone" as never }, ownerId)).toThrow(/counter, kitchen, bar or office/);
    for (let i = 0; i < 19; i++) svc.create({ name: `S${i}`, kind: "office" }, ownerId);
    expect(() => svc.create({ name: "One more", kind: "office" }, ownerId)).toThrow(/At most 20/);
  });

  it("pairs with the code once, then the token works and the code does not", () => {
    const s = svc.create({ name: "Kitchen", kind: "kitchen" }, ownerId);
    const { code, expiresAt } = svc.createPairing(s.id, ownerId);
    expect(code).toMatch(/^\d{3}-\d{3}-\d{3}$/);
    expect(Date.parse(expiresAt) - t).toBe(5 * 60_000);
    const paired = svc.pair(code)!;
    expect(paired.station).toMatchObject({ name: "Kitchen", status: "paired" });
    expect(paired.token).toMatch(/^tbst1\.[0-9a-f-]{36}\.[A-Za-z0-9_-]+$/);
    expect(svc.pair(code)).toBeNull(); // used
    expect(svc.checkToken(paired.token)).toMatchObject({ id: s.id, kind: "kitchen" });
    // only hashes are stored
    const raw = JSON.stringify(db.prepare("SELECT * FROM stations").all()) + JSON.stringify(db.prepare("SELECT * FROM station_pairings").all());
    expect(raw).not.toContain(paired.token.split(".")[2]!);
    expect(raw).not.toContain(code.replace(/-/g, ""));
  });

  it("burns a code after 5 wrong tries and refuses an expired one", () => {
    const s = svc.create({ name: "Bar", kind: "bar" }, ownerId);
    const { code } = svc.createPairing(s.id, ownerId);
    for (let i = 0; i < 5; i++) expect(svc.pair("000-000-000")).toBeNull();
    expect(svc.pair(code)).toBeNull(); // burned, even with the right code
    const again = svc.createPairing(s.id, ownerId);
    t += 5 * 60_000 + 1;
    expect(svc.pair(again.code)).toBeNull(); // expired
  });

  it("a new code replaces the earlier unused one", () => {
    const a = svc.create({ name: "A", kind: "kitchen" }, ownerId);
    const b = svc.create({ name: "B", kind: "bar" }, ownerId);
    const first = svc.createPairing(a.id, ownerId);
    const second = svc.createPairing(b.id, ownerId);
    expect(svc.pair(first.code)).toBeNull();
    expect(svc.pair(second.code)!.station.name).toBe("B");
  });

  it("removing a station stops its token at once and frees its name; pairing again replaces the token", () => {
    const s = svc.create({ name: "Kitchen", kind: "kitchen" }, ownerId);
    const p1 = svc.pair(svc.createPairing(s.id, ownerId).code)!;
    const p2 = svc.pair(svc.createPairing(s.id, ownerId).code)!;
    expect(svc.checkToken(p1.token)).toBeNull(); // replaced
    expect(svc.checkToken(p2.token)).not.toBeNull();
    svc.remove(s.id);
    expect(svc.checkToken(p2.token)).toBeNull();
    expect(svc.list()).toEqual([]);
    expect(() => svc.createPairing(s.id, ownerId)).toThrow(/not found/);
    expect(() => svc.create({ name: "kitchen", kind: "kitchen" }, ownerId)).not.toThrow();
  });

  it("refuses tokens that are malformed, forged or for another station", () => {
    const a = svc.create({ name: "A", kind: "kitchen" }, ownerId);
    const pa = svc.pair(svc.createPairing(a.id, ownerId).code)!;
    const secret = pa.token.split(".")[2]!;
    expect(svc.checkToken("nonsense")).toBeNull();
    expect(svc.checkToken(`tbst1.${a.id}.${"x".repeat(43)}`)).toBeNull();
    expect(svc.checkToken(`tbst1.${"0".repeat(8)}-0000-0000-0000-${"0".repeat(12)}.${secret}`)).toBeNull();
    expect(svc.checkToken(`tbov1.${a.id}.${secret}`)).toBeNull(); // an owner phone credential is not a station token
  });

  it("records last seen at most every 30 seconds", () => {
    const s = svc.create({ name: "Kitchen", kind: "kitchen" }, ownerId);
    const p = svc.pair(svc.createPairing(s.id, ownerId).code)!;
    const seen = () => (db.prepare("SELECT last_seen_at FROM stations").get() as { last_seen_at: string }).last_seen_at;
    const first = seen();
    t += 10_000;
    svc.checkToken(p.token);
    expect(seen()).toBe(first);
    t += 25_000;
    svc.checkToken(p.token);
    expect(seen()).not.toBe(first);
  });

  it("lists owner phones with the stations without giving them more power", () => {
    db.prepare("INSERT INTO owner_view_devices (id, name, secret_salt, secret_hash, created_by, created_at) VALUES ('d1', 'Owner phone', 's', 'h', ?, '2026-12-01T00:00:00.000Z')").run(ownerId);
    svc.create({ name: "Kitchen", kind: "kitchen" }, ownerId);
    expect(svc.list().map((x) => [x.name, x.kind])).toEqual([["Kitchen", "kitchen"], ["Owner phone", "owner_phone"]]);
    expect(stationCeiling("owner_phone")).toEqual(["owner.view"]);
  });

  it("renames and validates the port setting", () => {
    const s = svc.create({ name: "Kitchen", kind: "kitchen" }, ownerId);
    svc.create({ name: "Bar", kind: "bar" }, ownerId);
    expect(svc.rename(s.id, "Hot kitchen").name).toBe("Hot kitchen");
    expect(() => svc.rename(s.id, "bar")).toThrow(/already exists/);
    expect(svc.config()).toEqual({ enabled: false, port: 8788, lan: false, tunnelHost: null });
    expect(svc.setConfig({ enabled: true, port: 9000, lan: true })).toEqual({ enabled: true, port: 9000, lan: true, tunnelHost: null });
    expect(svc.setConfig({ enabled: true, port: 9000, lan: false, tunnelHost: "https://Shop.Example.com/" }).tunnelHost).toBe("shop.example.com");
    expect(svc.setConfig({ enabled: true, port: 9000, lan: false }).tunnelHost).toBe("shop.example.com"); // left alone when not mentioned
    expect(svc.setConfig({ enabled: true, port: 9000, lan: false, tunnelHost: "" }).tunnelHost).toBeNull();
    expect(() => svc.setConfig({ enabled: true, port: 80, lan: false })).toThrow(/1024/);
  });
});

describe("what a station may do: two keys", () => {
  it("a kitchen or bar screen can work the queue with nobody signed in, and nothing else", () => {
    for (const k of ["kitchen", "bar"] as const) {
      expect(stationAllows(k, null, "kitchen.view")).toBe(true);
      expect(stationAllows(k, null, "kitchen.update")).toBe(true);
      expect(stationAllows(k, "owner", "sell")).toBe(false);
      expect(stationAllows(k, "owner", "refund")).toBe(false);
      expect(stationScreens(k)).toEqual(["kitchen"]);
    }
  });

  it("a counter needs a person, and the role still limits what they can do there", () => {
    expect(stationAllows("counter", null, "sell")).toBe(false);
    expect(stationAllows("counter", "cashier", "sell")).toBe(true);
    expect(stationAllows("counter", "cashier", "refund")).toBe(false); // role says no
    expect(stationAllows("counter", "manager", "refund")).toBe(true);
    expect(stationAllows("counter", "owner", "settings.manage")).toBe(false); // ceiling says no
    expect(stationAllows("counter", "cashier", "kitchen.update")).toBe(true);
  });

  it("an office cannot sell, and a cashier there cannot see profit", () => {
    expect(stationAllows("office", "owner", "sell")).toBe(false);
    expect(stationAllows("office", "owner", "void")).toBe(false);
    expect(stationAllows("office", "owner", "reports.view")).toBe(true);
    expect(stationAllows("office", "owner", "finance.view")).toBe(true);
    expect(stationAllows("office", "manager", "finance.view")).toBe(false);
    expect(stationAllows("office", "cashier", "reports.view")).toBe(false);
  });

  it("no station can manage settings, staff or the audit log", () => {
    for (const k of ["counter", "kitchen", "bar", "office", "owner_phone"] as const) {
      for (const a of ["settings.manage", "users.manage", "audit.view"] as const) expect(stationAllows(k, "owner", a)).toBe(false);
    }
  });
});
