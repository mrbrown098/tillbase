// Checks the owner phone page (packages/portal) in a real browser at 360 px and 1366x768, against the real owner-view
// gateway from the core on a generated DEMO shop. A tiny test server stands in for the app's phone-view server: it
// speaks the same /api/owner/<op> JSON and sends the same security headers (no inline script or style, no external
// files), so anything the page does that the real server would block shows up here as a console error.
//
//   node scripts/e2e-portal.mjs [--shots dir]
//
// Needs: `npm run build -w @tillbase/core`, SQLite built for NODE (`npm run rebuild:node`), and a Chromium that
// Playwright can start (set TILLBASE_CHROMIUM to its path if `npx playwright install chromium` was not run).
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const root = resolve(fileURLToPath(import.meta.url), "..", "..");
const args = process.argv.slice(2);
const shots = args.includes("--shots") ? resolve(args[args.indexOf("--shots") + 1]) : null;
if (shots) mkdirSync(shots, { recursive: true });
const log = (m) => console.log(`[e2e portal] ${m}`);

// the page's own unit tests first
const unit = spawnSync(process.execPath, ["--test", join(root, "packages/portal/test/lib.test.mjs")], { encoding: "utf8" });
if (unit.status !== 0) { console.error(unit.stdout, unit.stderr); process.exit(1); }
log(`page logic tests: ${/# pass (\d+)/.exec(unit.stdout)?.[1]} passed`);

// build the page
const built = spawnSync(process.execPath, [join(root, "packages/portal/build.mjs")], { encoding: "utf8" });
if (built.status !== 0) { console.error(built.stderr); process.exit(1); }
const dist = join(root, "packages/portal/dist");

const { dayLabel } = await import(pathToFileURL(join(root, "packages/portal/src/lib.mjs")).href);
const core = await import(pathToFileURL(join(root, "packages/core/dist/index.js")).href);
const { seedDemo, OWNER_NAME } = await import(pathToFileURL(join(root, "scripts/demo-db.mjs")).href);
const tmp = mkdtempSync(join(tmpdir(), "tillbase-portal-e2e-"));
const dbFile = join(tmp, "demo.sqlite");
try { seedDemo(dbFile); } catch (e) {
  console.error(/NODE_MODULE_VERSION|was compiled against/.test(String(e)) ? "SQLite is built for Electron. Run: npm run rebuild:node" : e);
  process.exit(1);
}
const db = core.openDatabase(dbFile);
const svc = new core.OwnerViewService(db);
const gateway = new core.OwnerViewGateway(db);
const owner = new core.UserService(db).list().find((u) => u.role === "owner");
svc.setEnabled(true);

const SECURITY = {
  "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  "X-Content-Type-Options": "nosniff",
};
const TYPES = { ".mjs": "text/javascript; charset=utf-8", ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8" };
const STATUS = { DISABLED: 503, BAD_REQUEST: 400, RATE_LIMITED: 429, UNAUTHORIZED: 401, PAIRING_INVALID: 401 };
const server = createServer((req, res) => {
  const url = new URL(req.url, "http://local");
  const m = /^\/api\/owner\/([A-Za-z]+)$/.exec(url.pathname);
  if (m && req.method === "POST") {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      let body = {};
      try { body = JSON.parse(Buffer.concat(chunks).toString() || "{}"); } catch { /* bad json */ }
      const bearer = /^Bearer (\S+)$/.exec(req.headers.authorization ?? "");
      const r = gateway.handle({ ...body, op: m[1], ...(bearer ? { session: bearer[1] } : {}) }, req.socket.remoteAddress ?? "x");
      res.writeHead(r.ok ? 200 : STATUS[r.code] ?? 400, { ...SECURITY, "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(r));
    });
    return;
  }
  const rel = url.pathname === "/" ? "/index.html" : url.pathname;
  const file = join(dist, rel);
  if (!file.startsWith(dist) || !existsSync(file)) { res.writeHead(404, SECURITY); return res.end("Not found"); }
  res.writeHead(200, { ...SECURITY, "Content-Type": TYPES[extname(file)] ?? "text/plain" });
  res.end(readFileSync(file));
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const base = `http://127.0.0.1:${server.address().port}`;

const { chromium } = await import("playwright-core");
const browser = await chromium.launch({ executablePath: process.env.TILLBASE_CHROMIUM || undefined, args: ["--no-sandbox"] });
let failed = false;
try {
  const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, deviceScaleFactor: 2, hasTouch: true });
  const page = await ctx.newPage();
  page.setDefaultTimeout(6000);
  const problems = [];
  page.on("console", (m) => (m.type() === "error" || m.type() === "warning") && problems.push(`console ${m.type()}: ${m.text()}`));
  page.on("pageerror", (e) => problems.push(`page error: ${e.message}`));
  const shot = async (name) => shots && (await page.screenshot({ path: join(shots, `${name}.png`) }));
  const status = page.locator("#status");

  const today = core.dates.localDate(new Date());
  const expected = new core.DayCloseService(db).report(today);
  const fmt = (n) => (n < 0 ? "-" : "") + String(Math.floor(Math.abs(n) / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ",") + "." + String(Math.abs(n) % 100).padStart(2, "0");

  // ---- pairing -------------------------------------------------------------------------------------------------------------------
  await page.goto(base);
  await page.locator("#pairing").waitFor();
  assert.equal(await page.locator("#views").isHidden(), true, "no figures before the phone is connected");
  assert.equal(await page.locator("#out").isHidden(), true);
  await shot("1-connect-360x740");
  await page.fill("#code", "12");
  await page.getByRole("button", { name: "Connect" }).click();
  await page.getByText("The code has nine digits").waitFor();
  svc.createPairing(owner.id);
  await page.fill("#code", "000000000");
  assert.equal(await page.inputValue("#code"), "000-000-000", "the code is grouped as it is typed");
  await page.getByRole("button", { name: "Connect" }).click();
  await page.getByText(/That code did not work/).waitFor();
  log("pairing: short code and wrong code are refused in plain words");

  const { code } = svc.createPairing(owner.id);
  await page.fill("#code", code);
  await page.fill("#name", "Synthetic phone");
  await page.fill("#currency", "Rs");
  await page.getByRole("button", { name: "Connect" }).click();
  await page.locator("#views").waitFor();
  assert.equal(svc.devices().filter((d) => !d.revokedAt).length, 1, "the phone is on the owner's list");
  assert.equal(svc.devices()[0].name, "Synthetic phone");

  // ---- today ---------------------------------------------------------------------------------------------------------------------
  const card = (k) => page.locator(".card", { hasText: k }).locator(".v");
  await card("Net takings").waitFor();
  assert.equal(await card("Net takings").innerText(), `Rs ${fmt(expected.netTakingsMinor)}`, "net takings match the core's day close");
  assert.equal(await card("Sales").first().innerText(), String(expected.salesCount));
  assert.match(await page.locator("#updated").innerText(), /^Updated \d\d:\d\d$/);
  await shot("2-today-360x740");
  log(`today: net takings Rs ${fmt(expected.netTakingsMinor)} and ${expected.salesCount} sales match the core`);

  // ---- day close and days --------------------------------------------------------------------------------------------------------
  await page.getByRole("tab", { name: "Day close" }).click();
  await page.getByRole("heading", { name: "Cash drawer" }).waitFor();
  assert.equal(await page.locator("#next").isDisabled(), true, "no day after today");
  assert.match(await page.locator("#day-text").innerText(), /^\w{3} \d{1,2} \w{3} \d{4}$/);
  await page.locator("#prev").click();
  const yesterday = core.dates.addDays(today, -1);
  const yExpected = new core.DayCloseService(db).report(yesterday);
  await page.locator("#day-text", { hasText: dayLabel(yesterday) }).waitFor();
  await page.getByRole("heading", { name: "Cash drawer" }).waitFor();
  await page.locator(".card", { hasText: "Net takings" }).locator(".v", { hasText: `Rs ${fmt(yExpected.netTakingsMinor)}` }).waitFor(); // the previous day's own figure
  assert.equal(await page.locator("#next").isDisabled(), false);
  await shot("3-day-close-360x740");

  // ---- top items and low stock -----------------------------------------------------------------------------------------------
  await page.getByRole("tab", { name: "Top items" }).click();
  await page.getByRole("heading", { name: "Best sellers" }).waitFor();
  const topCore = gateway.topItems(yesterday, 10).items;
  const names = await page.locator("ul.list li > span:first-child").allInnerTexts();
  assert.equal(names.length, topCore.length, "every best seller is listed");
  assert.equal(names[0], `${topCore[0].name} × ${topCore[0].qty}`);
  await shot("4-top-items-360x740");
  await page.getByRole("tab", { name: "Low stock" }).click();
  await page.getByRole("heading", { name: "Running low" }).waitFor();
  assert.equal(await page.locator("#day-nav").isHidden(), true, "no day buttons on low stock");
  const lowCore = gateway.lowStock().items;
  assert.equal(await page.locator("ul.list li").count() || (await page.locator(".empty").count()), lowCore.length || 1);
  log("day close, previous day, best sellers and low stock match the core");

  // ---- a name that looks like HTML is shown as text -----------------------------------------------------------------------
  await page.route("**/api/owner/topItems", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, data: { date: today, items: [{ name: '<img src=x onerror="window.__hit=1"><b>Bold</b>', qty: 2, totalMinor: 1000 }] } }) }));
  await page.getByRole("tab", { name: "Top items" }).click();
  await page.getByText("<b>Bold</b>", { exact: false }).waitFor();
  assert.equal(await page.evaluate(() => window.__hit ?? null), null, "nothing from the shop's data is run as HTML");
  assert.equal(await page.locator("ul.list img, ul.list b").count(), 0);
  await page.unroute("**/api/owner/topItems");

  // ---- keyboard: tabs by arrow keys, focus is visible -----------------------------------------------------------------------
  await page.getByRole("tab", { name: "Today" }).focus();
  await page.keyboard.press("ArrowRight");
  await page.getByRole("heading", { name: /Cash drawer|Best sellers|Running low/ }).first().waitFor();
  assert.equal(await page.getByRole("tab", { name: "Day close" }).getAttribute("aria-selected"), "true", "arrow keys move between tabs");
  const outline = await page.evaluate(() => { document.querySelector("#refresh").focus(); return getComputedStyle(document.activeElement).outlineStyle; });
  assert.notEqual(outline, "none", "the focused control has a visible outline");

  // ---- stays connected after a reload; a session that ran out is renewed silently -------------------------------------------------
  await page.reload();
  await page.locator("#views").waitFor();
  assert.equal(await page.locator("#pairing").isHidden(), true, "a reload does not ask for a code again");
  await card("Net takings").waitFor();
  gateway.dropSessions();
  await page.getByRole("button", { name: "Refresh" }).click();
  await page.locator("#updated").getByText(/Updated/).waitFor();
  await page.waitForFunction(() => document.getElementById("status").textContent === "");
  assert.equal(await status.innerText(), "", "an expired session was renewed without bothering the owner");
  log("reload keeps the phone connected; an ended session is renewed");

  // ---- layout at 360 px and 1366x768 --------------------------------------------------------------------------------------------
  for (const [w, h] of [[360, 740], [1366, 768]]) {
    await page.setViewportSize({ width: w, height: h });
    for (const tab of ["Today", "Day close", "Top items", "Low stock"]) {
      await page.getByRole("tab", { name: tab }).click();
      await page.locator("#panel h2").first().waitFor();
      const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(over <= 0, `no sideways scrolling at ${w}px on ${tab} (${over}px)`);
      const small = await page.evaluate(() => [...document.querySelectorAll("button:not([hidden]), input")].filter((b) => !b.closest("[hidden]")).filter((b) => { const r = b.getBoundingClientRect(); return r.width > 0 && (r.height < 43.5 || r.width < 43.5); }).map((b) => b.id || b.textContent));
      assert.deepEqual(small, [], `every control is at least 44px at ${w}px on ${tab}`);
    }
    await page.getByRole("tab", { name: "Day close" }).click();
    await page.locator("#panel h2").first().waitFor();
    await shot(`5-day-close-${w}x${h}`);
  }
  await page.getByRole("tab", { name: "Today" }).click();
  await shot("6-today-1366x768");

  // ---- an owner removes the phone; switching off ------------------------------------------------------------------------------
  svc.setEnabled(false);
  await page.getByRole("button", { name: "Refresh" }).click();
  await status.getByText(/switched off/).waitFor();
  assert.equal(await page.locator("#views").isVisible(), true, "switched off is not the same as removed: the phone stays paired");
  svc.setEnabled(true);
  svc.revoke(svc.devices()[0].id);
  gateway.dropSessions();
  await page.getByRole("button", { name: "Refresh" }).click();
  await page.locator("#pairing").waitFor();
  await status.getByText(/not connected any more/).waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem("tillbase.owner.device")), null, "the old credential is forgotten");
  await shot("7-removed-360x740");
  log("switched off keeps the phone paired; a removed phone is sent back to the code screen");

  // a disconnect from the phone itself
  svc.createPairing(owner.id);
  const again = svc.createPairing(owner.id).code;
  await page.fill("#code", again);
  await page.getByRole("button", { name: "Connect" }).click();
  await page.locator("#views").waitFor();
  await page.getByRole("button", { name: "Disconnect this phone" }).click();
  await page.locator("#pairing").waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem("tillbase.owner.device")), null);
  assert.equal(gateway.sessionCount, 0, "the session ended on the shop side too");

  // the browser logs every refused request; the 401s and the 503 above were refused on purpose. Anything else (a 404, a blocked script) is a bug.
  const unexpected = problems.filter((p) => !/Failed to load resource: the server responded with a status of (401|503)/.test(p));
  assert.deepEqual(unexpected, [], "no console errors or warnings (this includes anything the page's security rules block)");
  log("PASSED");
} catch (e) {
  failed = true;
  console.error(e);
} finally {
  await browser.close().catch(() => undefined);
  await new Promise((ok) => server.close(ok));
  db.close();
  rmSync(tmp, { recursive: true, force: true });
}
if (failed) process.exit(1);
console.log("PASSED: the owner phone page works in a real browser.");
