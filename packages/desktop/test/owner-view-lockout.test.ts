import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openDatabase, type Db, type OwnerViewResult } from "@tillbase/core";
import { createHandlers } from "../electron/handlers";
import { createOwnerViewGateway } from "../electron/owner-view";
import type { TillbaseApi } from "../shared/api";

// Known issue #2: behind a tunnel, one stranger used to be able to pause phone sign-ins for 5 minutes for everybody,
// because one shared limit counted every wrong try. Tunnel traffic (lock-out keys that start with "tunnel:") now has
// its own shared limit, and a tunnel phone that signed in properly lately is not held back by it.

let db: Db;
let api: TillbaseApi;
let t: number;
const clock = () => t;
const code = (r: OwnerViewResult) => (r.ok ? "OK" : r.code);
const MINUTE = 60_000;

afterEach(() => {
  vi.useRealTimers();
});
beforeEach(async () => {
  t = new Date(2026, 11, 19, 12, 0).getTime();
  vi.useFakeTimers({ toFake: ["Date"], now: t });
  db = openDatabase(":memory:");
  api = createHandlers(db, "T1", clock);
  await api.setupOwner("Boss", "1111");
  await api.setOwnerView(true);
});

/** Pair a phone from `client` and return its device token. */
async function pairFrom(g: ReturnType<typeof createOwnerViewGateway>, client: string, name = "Phone A") {
  const { code: c } = await api.createOwnerPairing();
  const r = g.handle({ op: "pair", code: c, deviceName: name }, client);
  expect(r.ok).toBe(true);
  return (r as { data: { deviceToken: string } }).data.deviceToken;
}

/** 30 different strangers each make one wrong try: enough to trip a shared limit. */
function stormFrom(g: ReturnType<typeof createOwnerViewGateway>, prefix: string) {
  for (let i = 0; i < 30; i++) g.handle({ op: "signIn", deviceToken: "bad" }, `${prefix}${i}`);
}

describe("tunnel traffic has its own shared limit", () => {
  it("a storm of wrong tries through the tunnel does not stop phones on the shop's WiFi", async () => {
    const g = createOwnerViewGateway(db, clock);
    const wifiToken = await pairFrom(g, "192.168.1.20", "Shop WiFi phone");
    stormFrom(g, "tunnel:203.0.113.");
    // A brand-new tunnel client is held back by the tunnel's shared limit...
    expect(code(g.handle({ op: "signIn", deviceToken: "bad" }, "tunnel:198.51.100.7"))).toBe("RATE_LIMITED");
    // ...but the phone on the WiFi signs in as usual, and so can a new WiFi phone pair.
    expect(code(g.handle({ op: "signIn", deviceToken: wifiToken }, "192.168.1.20"))).toBe("OK");
    const { code: c } = await api.createOwnerPairing();
    expect(code(g.handle({ op: "pair", code: c, deviceName: "New WiFi phone" }, "192.168.1.31"))).toBe("OK");
  });

  it("and the other way round: a storm on the WiFi does not stop the tunnel", async () => {
    const g = createOwnerViewGateway(db, clock);
    stormFrom(g, "10.9.8.");
    expect(code(g.handle({ op: "signIn", deviceToken: "bad" }, "10.9.8.200"))).toBe("RATE_LIMITED");
    // A first pairing through the tunnel still works.
    const { code: c } = await api.createOwnerPairing();
    expect(code(g.handle({ op: "pair", code: c, deviceName: "Owner phone" }, "tunnel:198.51.100.7"))).toBe("OK");
  });

  it("the tunnel's shared limit lifts after 5 minutes", async () => {
    const g = createOwnerViewGateway(db, clock);
    stormFrom(g, "tunnel:203.0.113.");
    expect(code(g.handle({ op: "signIn", deviceToken: "bad" }, "tunnel:198.51.100.7"))).toBe("RATE_LIMITED");
    t += 5 * MINUTE + 1000;
    expect(code(g.handle({ op: "signIn", deviceToken: "bad" }, "tunnel:198.51.100.7"))).toBe("UNAUTHORIZED");
  });
});

describe("a tunnel phone the owner already uses keeps working during an attack", () => {
  const owner = "tunnel:198.51.100.7";

  it("signs in again while a brand-new tunnel client has to wait", async () => {
    const g = createOwnerViewGateway(db, clock);
    const token = await pairFrom(g, owner);
    stormFrom(g, "tunnel:203.0.113.");
    expect(code(g.handle({ op: "signIn", deviceToken: token }, owner))).toBe("OK");
    // A different, never-seen tunnel client with the right token is still held back (no way in by guessing during an attack).
    expect(code(g.handle({ op: "signIn", deviceToken: token }, "tunnel:198.51.100.99"))).toBe("RATE_LIMITED");
    // Pairing a new phone from a new tunnel address waits too.
    const { code: c } = await api.createOwnerPairing();
    expect(code(g.handle({ op: "pair", code: c, deviceName: "Another" }, "tunnel:198.51.100.99"))).toBe("RATE_LIMITED");
  });

  it("is still held to its own per-phone limit (5 wrong tries, then a pause)", async () => {
    const g = createOwnerViewGateway(db, clock);
    await pairFrom(g, owner);
    for (let i = 0; i < 5; i++) expect(code(g.handle({ op: "signIn", deviceToken: "bad" }, owner))).toBe("UNAUTHORIZED");
    expect(code(g.handle({ op: "signIn", deviceToken: "bad" }, owner))).toBe("RATE_LIMITED");
  });

  it("is forgotten after 7 days without a proper sign-in, and when the app restarts", async () => {
    const g = createOwnerViewGateway(db, clock);
    const token = await pairFrom(g, owner);
    t += 7 * 24 * 60 * MINUTE + MINUTE;
    stormFrom(g, "tunnel:203.0.113.");
    expect(code(g.handle({ op: "signIn", deviceToken: token }, owner))).toBe("RATE_LIMITED");

    // A new gateway (the app was restarted) starts with nobody known and no storm.
    const fresh = createOwnerViewGateway(db, clock);
    expect(code(fresh.handle({ op: "signIn", deviceToken: token }, owner))).toBe("OK");
  });

  it("does not become 'known' by failing: only a pairing or sign-in that worked counts", async () => {
    const g = createOwnerViewGateway(db, clock);
    const token = await pairFrom(g, "192.168.1.20");
    g.handle({ op: "signIn", deviceToken: "bad" }, "tunnel:198.51.100.50");
    stormFrom(g, "tunnel:203.0.113.");
    expect(code(g.handle({ op: "signIn", deviceToken: token }, "tunnel:198.51.100.50"))).toBe("RATE_LIMITED");
  });
});

describe("what did not change", () => {
  it("shop-WiFi clients still share the old overall limit of 30 wrong tries", async () => {
    const g = createOwnerViewGateway(db, clock);
    const token = await pairFrom(g, "192.168.1.20");
    stormFrom(g, "10.9.8.");
    expect(code(g.handle({ op: "signIn", deviceToken: token }, "192.168.1.21"))).toBe("RATE_LIMITED");
  });
});
