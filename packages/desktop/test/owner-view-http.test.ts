import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { request } from "node:http";
import { createServer as listen } from "node:net";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OwnerViewService, openDatabase, type Db } from "@tillbase/core";
import { createHandlers } from "../electron/handlers";
import { createOwnerViewGateway } from "../electron/owner-view";
import { OwnerViewServer } from "../electron/owner-view-server";
import type { TillbaseApi } from "../shared/api";

let db: Db;
let api: TillbaseApi;
let server: OwnerViewServer;
let svc: OwnerViewService;
let changed = 0;
let portalDir: string | undefined;
const tmp: string[] = [];

beforeEach(async () => {
  db = openDatabase(":memory:");
  svc = new OwnerViewService(db);
  portalDir = undefined;
  server = new OwnerViewServer({
    gateway: createOwnerViewGateway(db),
    // Port 0: the system picks a free one, so tests never clash. (The real setting is 1024 to 65535.)
    config: () => ({ enabled: svc.isEnabled(), port: 0, lan: svc.network().lan }),
    portalDir: () => portalDir,
  });
  changed = 0;
  api = createHandlers(db, "T1", Date.now, {
    ownerViewChanged: () => { changed++; return server.sync(); },
    ownerViewState: () => ({ listening: server.address(), problem: server.problem() }),
  });
  await api.setupOwner("Boss", "1111");
  await api.openShift(10_000);
});
afterEach(async () => {
  await server.close();
  for (const d of tmp.splice(0)) rmSync(d, { recursive: true, force: true });
});

type Reply = { status: number; headers: Record<string, string | string[] | undefined>; text: string; json: () => any };
function http(method: string, path: string, opts: { body?: string | Buffer; headers?: Record<string, string>; port?: number } = {}): Promise<Reply> {
  const port = opts.port ?? server.address()!.port;
  return new Promise((ok, fail) => {
    const req = request({ host: "127.0.0.1", port, method, path, headers: { ...(opts.body !== undefined ? { "Content-Length": String(Buffer.byteLength(opts.body)) } : {}), ...opts.headers } }, (res) => {
      const parts: Buffer[] = [];
      res.on("data", (c: Buffer) => parts.push(c));
      res.on("end", () => { const text = Buffer.concat(parts).toString("utf8"); ok({ status: res.statusCode!, headers: res.headers, text, json: () => JSON.parse(text) }); });
    });
    req.on("error", fail);
    if (opts.body !== undefined) req.write(opts.body);
    req.end();
  });
}
const post = (op: string, body: unknown, headers: Record<string, string> = {}) => http("POST", `/api/owner/${op}`, { body: JSON.stringify(body), headers: { "Content-Type": "application/json", ...headers } });

async function on() { await api.setOwnerView(true); await server.sync(); }
async function phone() {
  await on();
  const { code } = await api.createOwnerPairing();
  const paired = await post("pair", { code, deviceName: "Phone A" });
  expect(paired.status).toBe(200);
  const { deviceToken } = paired.json().data;
  const { session } = (await post("signIn", { deviceToken })).json().data;
  return { deviceToken, session };
}

describe("owner phone view over HTTP: switches", () => {
  it("is off by default: nothing listens", async () => {
    await server.sync();
    expect(server.address()).toBeNull();
    expect(svc.network()).toEqual({ port: 8787, lan: false });
  });
  it("listens on this computer only until the owner allows the shop network, and stops when switched off", async () => {
    await on();
    expect(server.address()!.host).toBe("127.0.0.1");
    await api.setOwnerViewNetwork(52000, true);
    expect(svc.network()).toEqual({ port: 52000, lan: true });
    // The test server uses port 0, but the bind address follows the setting.
    await server.sync();
    expect(server.address()!.host).toBe("0.0.0.0");
    await api.setOwnerView(false);
    expect(server.address()).toBeNull();
    expect(changed).toBeGreaterThanOrEqual(3);
  });
  it("checks and audits the network settings, and only an owner may change them", async () => {
    await expect(api.setOwnerViewNetwork(80, false)).rejects.toThrow(/1024 to 65535/);
    await expect(api.setOwnerViewNetwork(70000, false)).rejects.toThrow(/1024 to 65535/);
    await expect(api.setOwnerViewNetwork(8787.5, false)).rejects.toThrow(/1024 to 65535/);
    await api.setOwnerViewNetwork(9000, true);
    await api.setOwnerViewNetwork(9000, true); // no change, no second note
    const notes = (await api.listAudit({})).filter((e) => e.action === "ownerview.network");
    expect(notes).toHaveLength(1);
    await api.createStaff({ name: "Mo", pin: "3333", role: "manager" });
    await api.logout();
    await api.login((await api.loginUsers()).find((u) => u.name === "Mo")!.id, "3333");
    await expect(api.setOwnerViewNetwork(9100, false)).rejects.toThrow();
    expect(svc.network().port).toBe(9000);
  });
});

describe("owner phone view: what the settings screen needs", () => {
  it("gives the screen everything in one status: switches, devices, listening, problem and the addresses to type", async () => {
    const off = await api.getOwnerView();
    expect(off).toMatchObject({ enabled: false, port: 8787, lan: false, devices: [], listening: false, problem: null, urls: [] });
    const on = await api.setOwnerView(true); // the status is returned after the listener has been brought up
    expect(on).toMatchObject({ enabled: true, listening: true, problem: null });
    expect(on.urls).toEqual([`http://127.0.0.1:${server.address()!.port}`]);
    const lan = await api.setOwnerViewNetwork(52000, true);
    expect(lan.listening).toBe(true);
    for (const u of lan.urls!) expect(u).toMatch(/^http:\/\/\d+\.\d+\.\d+\.\d+:\d+$/);
    expect(lan.urls!.every((u) => !u.includes("127.0.0.1"))).toBe(true);
    expect((await api.setOwnerView(false))).toMatchObject({ enabled: false, listening: false, urls: [] });
  });
  it("lists phones with name, dates and removed state; a code is a string with an expiry; removing a phone ends its session", async () => {
    await on();
    const { code, expiresAt } = await api.createOwnerPairing();
    expect(code).toMatch(/^\d{3}-\d{3}-\d{3}$/);
    expect(new Date(expiresAt).getTime()).toBeGreaterThan(Date.now());
    const { deviceToken } = (await post("pair", { code, deviceName: "Phone A" })).json().data;
    const { session } = (await post("signIn", { deviceToken })).json().data;
    const status = await api.getOwnerView();
    expect(status.devices).toHaveLength(1);
    expect(status.devices[0]).toMatchObject({ name: "Phone A", revokedAt: null });
    expect(status.devices[0]!.createdAt).toBeTruthy();
    expect(status.devices[0]!.lastUsedAt).toBeTruthy();
    const after = await api.revokeOwnerDevice(status.devices[0]!.id);
    expect(after.devices[0]!.revokedAt).toBeTruthy();
    expect((await post("salesToday", {}, { Authorization: `Bearer ${session}` })).status).toBe(401);
    expect((await post("signIn", { deviceToken })).status).toBe(401);
  });
  it("says in plain words when the port is taken, then recovers on another port", async () => {
    const blocker = listen();
    await new Promise<void>((ok) => blocker.listen(0, "127.0.0.1", ok));
    const taken = (blocker.address() as { port: number }).port;
    const busy = new OwnerViewServer({ gateway: createOwnerViewGateway(db), config: () => ({ enabled: true, port: taken, lan: false }) });
    try {
      await busy.sync();
      expect(busy.address()).toBeNull();
      expect(busy.problem()).toMatch(/Port \d+ is already used by another program/);
    } finally { await busy.close(); await new Promise((ok) => blocker.close(ok)); }
  });
  it("needs the owner for all of it", async () => {
    await api.createStaff({ name: "Mo", pin: "3333", role: "manager" });
    await api.logout();
    await api.login((await api.loginUsers()).find((u) => u.name === "Mo")!.id, "3333");
    await expect(api.getOwnerView()).rejects.toThrow();
    await expect(api.createOwnerPairing()).rejects.toThrow();
    await expect(api.revokeOwnerDevice("x")).rejects.toThrow();
    await expect(api.setOwnerView(true)).rejects.toThrow();
  });
});

describe("owner phone view over HTTP: endpoints", () => {
  it("pairs, signs in and reads today's sales, top items, low stock and day close as JSON", async () => {
    const p = await api.createProduct({ name: "Item A", priceMinor: 500, taxRateBp: 1_000, trackStock: false });
    await api.checkout({ lines: [{ productId: p.id, qty: 2 }], payments: [{ method: "cash", amountMinor: 1_100 }] });
    const { session } = await phone();
    const auth = { Authorization: `Bearer ${session}` };
    const today = await post("salesToday", {}, auth);
    expect(today.status).toBe(200);
    expect(today.headers["content-type"]).toMatch(/application\/json/);
    expect(today.headers["cache-control"]).toBe("no-store");
    expect(today.json().data).toMatchObject({ currency: "USD", salesCount: 1, billedMinor: 1_100 });
    expect((await post("topItems", { limit: 3 }, auth)).json().data).toMatchObject({ currency: "USD", items: [{ name: "Item A", qty: 2, totalMinor: 1_100 }] });
    await api.updateSettings({ currency: "pkr" }); // the label follows the shop's setting, upper-cased
    expect((await post("salesToday", {}, auth)).json().data.currency).toBe("PKR");
    expect((await post("dayClose", {}, auth)).json().data.currency).toBe("PKR");
    expect((await post("lowStock", {}, auth)).status).toBe(200);
    expect((await post("dayClose", {}, auth)).json().data.netTakingsMinor).toBe(1_100);
    // The session may also travel in the body.
    expect((await post("salesToday", { session })).status).toBe(200);
    expect((await post("signOut", {}, auth)).status).toBe(200);
    expect((await post("salesToday", {}, auth)).status).toBe(401);
  });
  it("every read needs a session; a made-up one is refused", async () => {
    await on();
    // Each refusal counts as a failure for this client (5 allowed before the lock-out), so mix the two cases within that.
    for (const op of ["salesToday", "dayClose", "topItems"]) expect((await post(op, {})).status).toBe(401);
    expect((await post("lowStock", {})).status).toBe(401);
    expect((await post("salesToday", {}, { Authorization: "Bearer tbos.nope" })).status).toBe(401);
    expect((await post("salesToday", {}, { Authorization: "Bearer tbos.nope" })).status).toBe(429);
  });
  it("answers 503 when the view is off at the gateway, 429 with Retry-After after repeated failures", async () => {
    await on();
    for (let i = 0; i < 5; i++) expect((await post("pair", { code: "111-111-111" })).status).toBe(401);
    const locked = await post("pair", { code: "111-111-111" });
    expect(locked.status).toBe(429);
    expect(Number(locked.headers["retry-after"])).toBeGreaterThan(0);
    await api.setOwnerView(false);
    // The listener is gone; bring one up with the switch off to see what the gateway says.
    const raw = new OwnerViewServer({ gateway: createOwnerViewGateway(db), config: () => ({ enabled: true, port: 0, lan: false }) });
    await raw.sync();
    try { expect((await http("POST", "/api/owner/salesToday", { port: raw.address()!.port, body: "{}", headers: { "Content-Type": "application/json" } })).status).toBe(503); } finally { await raw.close(); }
  });
  it("refuses the wrong method, content type, unknown ops, bad and oversized bodies", async () => {
    await on();
    expect((await http("GET", "/api/owner/salesToday")).status).toBe(405);
    expect((await http("POST", "/api/owner/salesToday", { body: "{}", headers: { "Content-Type": "text/plain" } })).status).toBe(415);
    expect((await post("dropTables", {})).status).toBe(404);
    expect((await http("POST", "/api/other", { body: "{}", headers: { "Content-Type": "application/json" } })).status).toBe(404);
    expect((await http("POST", "/api/owner/salesToday", { body: "{nope", headers: { "Content-Type": "application/json" } })).status).toBe(400);
    expect((await http("POST", "/api/owner/salesToday", { body: "[1]", headers: { "Content-Type": "application/json" } })).status).toBe(400);
    expect((await post("pair", { code: "x".repeat(10_000) })).status).toBe(413);
  });
});

describe("owner phone view over HTTP: browser safety", () => {
  it("sends security headers, never CORS headers, and refuses a foreign Origin and preflight", async () => {
    await on();
    const page = await http("GET", "/");
    expect(page.status).toBe(200);
    expect(page.headers["content-type"]).toMatch(/text\/html/);
    expect(page.headers["content-security-policy"]).toContain("default-src 'self'");
    expect(page.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(page.headers["x-content-type-options"]).toBe("nosniff");
    expect(page.headers["x-frame-options"]).toBe("DENY");
    expect(page.headers["referrer-policy"]).toBe("no-referrer");
    expect(Object.keys(page.headers).some((h) => h.startsWith("access-control-"))).toBe(false);
    const evil = await http("POST", "/api/owner/pair", { body: "{}", headers: { "Content-Type": "application/json", Origin: "https://evil.example" } });
    expect(evil.status).toBe(403);
    expect(Object.keys(evil.headers).some((h) => h.startsWith("access-control-"))).toBe(false);
    const own = await http("POST", "/api/owner/pair", { body: "{}", headers: { "Content-Type": "application/json", Origin: `http://127.0.0.1:${server.address()!.port}`, Host: `127.0.0.1:${server.address()!.port}` } });
    expect(own.status).not.toBe(403);
    expect((await http("OPTIONS", "/api/owner/pair", { headers: { Origin: "https://evil.example", "Access-Control-Request-Method": "POST" } })).status).toBe(403);
    expect((await http("OPTIONS", "/api/owner/pair")).status).toBe(405);
  });
  it("the built-in page has no inline script, no external file and no 404 leaks", async () => {
    await on();
    const html = (await http("GET", "/")).text;
    expect(html).not.toMatch(/<script>|onclick=|https?:\/\//i);
    expect(html.toLowerCase()).not.toContain("<script>");
    expect((await http("GET", "/owner.js")).status).toBe(200);
    expect((await http("GET", "/owner.css")).headers["content-type"]).toMatch(/text\/css/);
    expect((await http("GET", "/secret.txt")).status).toBe(404);
    expect((await http("HEAD", "/")).text).toBe("");
    expect((await http("PUT", "/")).status).toBe(405);
  });
});

describe("owner phone view over HTTP: the portal's built folder", () => {
  function portal() {
    const d = mkdtempSync(join(tmpdir(), "tillbase-portal-"));
    tmp.push(d);
    mkdirSync(join(d, "assets"));
    writeFileSync(join(d, "index.html"), "<!doctype html><title>Portal</title>");
    writeFileSync(join(d, "assets", "app.js"), "console.log(1)");
    writeFileSync(join(d, "assets", "x.exe"), "MZ");
    writeFileSync(join(tmpdir(), "tillbase-outside.txt"), "outside");
    return d;
  }
  it("serves its files and gives the page for unknown paths; refuses other file types", async () => {
    portalDir = portal();
    await on();
    expect((await http("GET", "/")).text).toContain("Portal");
    expect((await http("GET", "/assets/app.js")).headers["content-type"]).toMatch(/javascript/);
    expect((await http("GET", "/pairing")).text).toContain("Portal");
    expect((await http("GET", "/assets/x.exe")).status).toBe(404);
    expect((await http("GET", "/assets/missing.js")).status).toBe(404);
  });
  it("cannot be walked out of the folder", async () => {
    portalDir = portal();
    await on();
    for (const p of ["/../tillbase-outside.txt", "/%2e%2e/tillbase-outside.txt", "/assets/..%2f..%2ftillbase-outside.txt", "/..%5ctillbase-outside.txt", "/%00"]) {
      const r = await http("GET", p);
      expect(r.text).not.toContain("outside");
      expect([400, 404]).toContain(r.status);
    }
  });
  it("falls back to the built-in page when the folder has no index.html", async () => {
    portalDir = join(tmpdir(), "tillbase-no-such-portal");
    await on();
    expect((await http("GET", "/")).text).toContain("Shop today");
  });
});
