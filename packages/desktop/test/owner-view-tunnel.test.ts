import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { request } from "node:http";
import { OwnerViewService, normalizeTunnelHost, openDatabase, type Db, type OwnerViewResult } from "@tillbase/core";
import { createHandlers } from "../electron/handlers";
import { createOwnerViewGateway } from "../electron/owner-view";
import { OwnerViewServer } from "../electron/owner-view-server";
import type { TillbaseApi } from "../shared/api";

const HOST = "shop.example.com";
let db: Db;
let api: TillbaseApi;
let server: OwnerViewServer;
let svc: OwnerViewService;

beforeEach(async () => {
  db = openDatabase(":memory:");
  svc = new OwnerViewService(db);
  server = new OwnerViewServer({
    gateway: createOwnerViewGateway(db),
    config: () => ({ enabled: svc.isEnabled(), tunnelHost: svc.tunnel().host, port: 0, lan: false }),
  });
  api = createHandlers(db, "T1", Date.now, { ownerViewChanged: () => server.sync(), ownerViewState: () => ({ listening: server.address(), problem: server.problem() }) });
  await api.setupOwner("Boss", "1111");
  await api.setOwnerView(true);
});
afterEach(async () => { await server.close(); });

type Reply = { status: number; json: () => any };
function http(path: string, body: unknown, headers: Record<string, string> = {}, method = "POST"): Promise<Reply> {
  const text = JSON.stringify(body);
  return new Promise((ok, fail) => {
    const req = request({ host: "127.0.0.1", port: server.address()!.port, method, path, headers: { "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(text)), ...headers } }, (res) => {
      const parts: Buffer[] = [];
      res.on("data", (c: Buffer) => parts.push(c));
      res.on("end", () => { const t = Buffer.concat(parts).toString("utf8"); ok({ status: res.statusCode!, json: () => JSON.parse(t) }); });
    });
    req.on("error", fail);
    req.end(text);
  });
}
/** What cloudflared or `tailscale serve` send when a phone reaches the shop through the tunnel. */
const tunnel = (phoneAddress: string, extra: Record<string, string> = {}) => ({ Host: HOST, "X-Forwarded-For": phoneAddress, "X-Forwarded-Proto": "https", ...extra });
const badSignIn = (headers: Record<string, string>) => http("/api/owner/signIn", { deviceToken: "tbov1.00000000-0000-0000-0000-000000000000.aaaaaaaaaaaaaaaaaaaaaaaa" }, headers);

describe("tunnel mode: off by default, so no proxy header is ever believed", () => {
  it("is off after setup and the status says so", async () => {
    const st = await api.getOwnerView();
    expect(st.tunnelHost).toBeNull();
    expect([st.sessionHours, st.idleMinutes]).toEqual([8, 120]);
  });
  it("with it off, a forged X-Forwarded-For cannot dodge the lock-out: all those requests are one client", async () => {
    await server.sync();
    for (let i = 0; i < 5; i++) expect((await badSignIn({ "X-Forwarded-For": `198.51.100.${i}` })).status).toBe(401);
    expect((await badSignIn({ "X-Forwarded-For": "198.51.100.99" })).status).toBe(429);
  });
  it("with it off, a request that claims a tunnel host is not treated as one (no https needed, no 421)", async () => {
    await server.sync();
    const r = await badSignIn(tunnel("198.51.100.1", { "X-Forwarded-Proto": "http" }));
    expect(r.status).toBe(401);
  });
});

describe("tunnel mode: on", () => {
  beforeEach(async () => { await api.setOwnerViewTunnel(HOST, 8, 120); await server.sync(); });

  it("gives every phone its own lock-out, by the address the tunnel reports", async () => {
    for (let i = 0; i < 5; i++) expect((await badSignIn(tunnel("198.51.100.1"))).status).toBe(401);
    expect((await badSignIn(tunnel("198.51.100.1"))).status).toBe(429);
    expect((await badSignIn(tunnel("198.51.100.2"))).status).toBe(401); // another phone is not locked
    // A phone cannot hide behind a made-up first entry: the last one is the one the tunnel wrote.
    expect((await badSignIn(tunnel("1.2.3.4, 198.51.100.1"))).status).toBe(429);
    // Behind a carrier's IPv6, the end of the address changes all the time; the /64 is one phone.
    for (let i = 0; i < 5; i++) await badSignIn(tunnel(`2001:db8:1:2:${i}::${i + 1}`));
    expect((await badSignIn(tunnel("2001:db8:1:2:ffff::9"))).status).toBe(429);
    expect((await badSignIn(tunnel("2001:db8:1:3::1"))).status).toBe(401);
  });
  it("lets a phone with a good credential in through the tunnel, and sign in from there", async () => {
    const { code } = await api.createOwnerPairing();
    const paired = await http("/api/owner/pair", { code, deviceName: "Phone A" }, tunnel("198.51.100.7", { Origin: `https://${HOST}` }));
    expect(paired.status).toBe(200);
    const si = await http("/api/owner/signIn", { deviceToken: paired.json().data.deviceToken }, tunnel("198.51.100.7"));
    expect(si.status).toBe(200);
  });
  it("refuses another host name, plain http, and a foreign or wrong-scheme Origin", async () => {
    expect((await badSignIn(tunnel("198.51.100.1", { Host: "evil.example.net" }))).status).toBe(421);
    expect((await badSignIn(tunnel("198.51.100.1", { "X-Forwarded-Host": "evil.example.net" }))).status).toBe(421);
    expect((await badSignIn(tunnel("198.51.100.1", { "X-Forwarded-Proto": "http" }))).status).toBe(403);
    expect((await badSignIn(tunnel("198.51.100.1", { Origin: "https://evil.example.net" }))).status).toBe(403);
    expect((await badSignIn(tunnel("198.51.100.1", { Origin: `http://${HOST}` }))).status).toBe(403);
    expect((await badSignIn(tunnel("198.51.100.1", { Origin: `https://${HOST}` }))).status).toBe(401); // allowed, then just a wrong credential
  });
  it("still works for someone on this computer talking to it directly (no forwarded address)", async () => {
    const r = await badSignIn({});
    expect(r.status).toBe(401);
  });
  it("switching it off again goes back to ignoring the headers", async () => {
    await api.setOwnerViewTunnel(null, 8, 120);
    await server.sync();
    expect((await badSignIn(tunnel("198.51.100.1", { Host: "evil.example.net", "X-Forwarded-Proto": "http" }))).status).toBe(401);
    expect((await api.getOwnerView()).tunnelHost).toBeNull();
  });
});

describe("tunnel mode: settings", () => {
  it("cleans up a pasted address, refuses what is not a host name, checks the session limits", async () => {
    expect((await api.setOwnerViewTunnel("  https://Shop.Example.com/ ", 8, 120)).tunnelHost).toBe(HOST);
    for (const bad of ["http://shop.example.com", "shop", "192.168.1.5", "shop.example.com:8787", "shop.example.com/x", "a b.example.com", "https://evil.com@shop.example.com"]) {
      await expect(api.setOwnerViewTunnel(bad, 8, 120)).rejects.toThrow();
    }
    expect(() => normalizeTunnelHost("x.ts.net")).not.toThrow();
    await expect(api.setOwnerViewTunnel(HOST, 0, 120)).rejects.toThrow(/1 to 72/);
    await expect(api.setOwnerViewTunnel(HOST, 73, 120)).rejects.toThrow(/1 to 72/);
    await expect(api.setOwnerViewTunnel(HOST, 8, 4)).rejects.toThrow(/5 to 1440/);
    await expect(api.setOwnerViewTunnel(HOST, 8, 1441)).rejects.toThrow(/5 to 1440/);
    expect((await api.setOwnerViewTunnel(HOST, 2, 0)).idleMinutes).toBe(0);
    expect(svc.tunnel()).toEqual({ host: HOST, sessionHours: 2, idleMinutes: 0 });
  });
  it("audits a change (not a repeat), and only an owner may make it", async () => {
    await api.setOwnerViewTunnel(HOST, 8, 120);
    await api.setOwnerViewTunnel(HOST, 8, 120);
    expect((await api.listAudit({})).filter((e) => e.action === "ownerview.tunnel")).toHaveLength(1);
    await api.createStaff({ name: "Mo", pin: "3333", role: "manager" });
    await api.logout();
    await api.login((await api.loginUsers()).find((u) => u.name === "Mo")!.id, "3333");
    await expect(api.setOwnerViewTunnel(null, 8, 120)).rejects.toThrow();
    expect(svc.tunnel().host).toBe(HOST);
  });
});

describe("sessions end", () => {
  let t: number;
  const code = (r: OwnerViewResult) => (r.ok ? "OK" : r.code);
  async function signedIn() {
    t = new Date(2026, 11, 8, 12, 0).getTime();
    const g = createOwnerViewGateway(db, () => t);
    const { code: c } = await api.createOwnerPairing();
    const p = g.handle({ op: "pair", code: c, deviceName: "Phone A" }, "p");
    const token = (p as { data: { deviceToken: string } }).data.deviceToken;
    const s = g.handle({ op: "signIn", deviceToken: token }, "p");
    return { g, token, session: (s as { data: { session: string } }).data.session };
  }
  it("stops after the owner's number of hours, and signing in again works; a run-out session is not counted as a wrong guess", async () => {
    await api.setOwnerViewTunnel(null, 1, 0);
    const { g, token, session } = await signedIn();
    expect(code(g.handle({ op: "salesToday", session }, "p"))).toBe("OK");
    t += 61 * 60_000;
    expect(code(g.handle({ op: "salesToday", session }, "p"))).toBe("UNAUTHORIZED");
    // The run-out session cost the phone nothing: it still has all five wrong-guess allowances left.
    for (let i = 0; i < 4; i++) expect(code(g.handle({ op: "salesToday", session: "tbos.guess" }, "p"))).toBe("UNAUTHORIZED");
    g.handle({ op: "signIn", deviceToken: token }, "p"); // a good sign-in clears the count
    const again = g.handle({ op: "signIn", deviceToken: token }, "p");
    expect(again.ok).toBe(true);
    expect(code(g.handle({ op: "salesToday", session: (again as { data: { session: string } }).data.session }, "p"))).toBe("OK");
    expect((again as { data: { expiresAt: string } }).data.expiresAt).toBe(new Date(t + 3_600_000).toISOString());
  });
  it("stops after sitting unused for the idle limit, but use keeps it alive", async () => {
    await api.setOwnerViewTunnel(null, 8, 10);
    const { g, session } = await signedIn();
    for (let i = 0; i < 4; i++) { t += 8 * 60_000; expect(code(g.handle({ op: "salesToday", session }, "p"))).toBe("OK"); }
    t += 11 * 60_000;
    expect(code(g.handle({ op: "salesToday", session }, "p"))).toBe("UNAUTHORIZED");
  });
});

describe("tunnel traffic has its own shared limit", () => {
  const wrongToken = (i: number) => `tbov1.00000000-0000-0000-0000-${String(i).padStart(12, "0")}.aaaaaaaaaaaaaaaaaaaaaaaa`;
  const bad = (i: number, headers: Record<string, string>) => http("/api/owner/signIn", { deviceToken: wrongToken(i) }, headers);

  it("30 wrong tries from many addresses through the tunnel lock the tunnel, not the phones on the shop's own network", async () => {
    await api.setOwnerViewTunnel(HOST, 8, 120);
    await server.sync();
    for (let i = 0; i < 30; i++) await bad(i, tunnel(`198.51.100.${i + 1}`));
    // Another phone, new to the tunnel: held back.
    expect((await bad(99, tunnel("203.0.113.9"))).status).toBe(429);
    // A phone talking directly (shop WiFi, or this computer): not affected.
    expect((await bad(98, {})).status).toBe(401);
  }, 60_000);
  it("and the other way round: wrong tries on the direct side do not lock the tunnel", async () => {
    await api.setOwnerViewTunnel(HOST, 8, 120);
    await server.sync();
    const gw = createOwnerViewGateway(db);
    for (let i = 0; i < 30; i++) gw.handle({ op: "signIn", deviceToken: wrongToken(i) }, `192.168.1.${i + 1}`);
    expect(gw.handle({ op: "signIn", deviceToken: wrongToken(1) }, "192.168.1.200")).toMatchObject({ ok: false, code: "RATE_LIMITED" });
    expect(gw.handle({ op: "signIn", deviceToken: wrongToken(2) }, "tunnel:198.51.100.7")).toMatchObject({ ok: false, code: "UNAUTHORIZED" });
  }, 60_000);
});
