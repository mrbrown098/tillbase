// Checks the Phone view settings page in the real app on a generated DEMO shop: only the owner can see it, switch on and
// off, port and network choice, a pairing code with its countdown, a REAL phone pairing over HTTP with that code, the
// phone appearing on the list, removing it (its credential stops working), and layout at 1366x768 and 360 px.
// Synthetic data only.
//
//   node scripts/e2e-owner-view-settings.mjs [--shots dir]
//
// Needs the app built and SQLite prepared for Electron (see e2e-checkout.mjs). Re-runs itself under xvfb-run on Linux.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const root = resolve(fileURLToPath(import.meta.url), "..", "..");
const args = process.argv.slice(2);
const shots = args.includes("--shots") ? resolve(args[args.indexOf("--shots") + 1]) : null;

if (process.platform === "linux" && !process.env.DISPLAY && !process.env.TILLBASE_UNDER_XVFB) {
  const r = spawnSync("xvfb-run", ["-a", "-s", "-screen 0 1600x1000x24", process.execPath, ...process.argv.slice(1)], {
    stdio: "inherit",
    env: { ...process.env, TILLBASE_UNDER_XVFB: "1" },
  });
  if (r.error) {
    console.error("No display and xvfb-run was not found. Install it (for example: sudo apt-get install xvfb) and try again.");
    process.exit(1);
  }
  process.exit(r.status ?? 1);
}

const require = createRequire(join(root, "packages", "desktop", "package.json"));
const electronBinary = require("electron");
const sqlitePath = require.resolve("better-sqlite3");
const { _electron: electron } = await import("playwright-core");
const { OWNER_NAME, OWNER_PIN, CASHIER_NAME, CASHIER_PIN } = await import(new URL("./demo-db.mjs", import.meta.url).href);

const log = (m) => console.log(`[e2e owner view settings] ${m}`);
const tmp = mkdtempSync(join(tmpdir(), "tillbase-owner-view-e2e-"));
const dbFile = join(tmp, "demo.sqlite");
if (shots) mkdirSync(shots, { recursive: true });

/** Run SQL against the shop's file using Electron's own Node, so it is the same SQLite build as the app. */
function sql(query) {
  const r = spawnSync(
    electronBinary,
    ["-e", `const D=require(process.env.SQLITE);const d=new D(process.env.DBFILE,{readonly:true});console.log(JSON.stringify(d.prepare(process.env.SQL).all()));`],
    { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", SQLITE: sqlitePath, DBFILE: dbFile, SQL: query }, encoding: "utf8" },
  );
  if (r.status !== 0) throw new Error(`database query failed: ${r.stderr}`);
  return JSON.parse(r.stdout.trim().split("\n").at(-1));
}
const one = (query) => Object.values(sql(query)[0] ?? {})[0];

const seed = spawnSync(electronBinary, [join(root, "scripts", "demo-db.mjs"), dbFile], {
  env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
  encoding: "utf8",
});
if (seed.status !== 0) {
  process.stderr.write(seed.stderr ?? "");
  console.error(
    /NODE_MODULE_VERSION|was compiled against/.test(seed.stderr ?? "")
      ? "SQLite is built for Node, not Electron. Run: npm run rebuild -w @tillbase/desktop"
      : "Could not create the demo shop.",
  );
  process.exit(1);
}


// The real phone page: build the portal and let the app's own server serve it, as an installed app does from resources/portal.
const portalBuild = spawnSync(process.execPath, [join(root, "packages", "portal", "build.mjs")], { encoding: "utf8" });
if (portalBuild.status !== 0) { process.stderr.write(portalBuild.stderr ?? ""); console.error("Could not build the portal."); process.exit(1); }
const env = { ...process.env, TILLBASE_DB: dbFile, TILLBASE_PORTAL_DIR: join(root, "packages", "portal", "dist") };
delete env.ELECTRON_RUN_AS_NODE;
delete env.VITE_DEV_SERVER_URL;
const launchArgs = ["."];
if (process.platform === "linux") launchArgs.push("--no-sandbox", "--disable-gpu");



const problems = [];
const net = await import("node:net");
const freePort = () => new Promise((ok) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => ok(p)); }); });
const post = async (port, op, body, session) => {
  const res = await fetch(`http://127.0.0.1:${port}/api/owner/${op}`, { method: "POST", headers: { "Content-Type": "application/json", ...(session ? { Authorization: `Bearer ${session}` } : {}) }, body: JSON.stringify(body) });
  return res.json();
};
const app = await electron.launch({ executablePath: electronBinary, args: launchArgs, cwd: join(root, "packages", "desktop"), env, timeout: 60_000 });
let failed = false;
let page;
try {
  page = await app.firstWindow();
  page.setDefaultTimeout(6000);
  page.on("console", (m) => m.type() === "error" && problems.push(`console error: ${m.text()}`));
  page.on("pageerror", (e) => problems.push(`page error: ${e.message}`));
  const shot = async (name) => shots && (await page.screenshot({ path: join(shots, `${name}.png`) }));
  const resize = async (w, h) => {
    await app.evaluate(({ BrowserWindow }, [w, h]) => { const win = BrowserWindow.getAllWindows()[0]; win.setMinimumSize(100, 100); win.setContentSize(w, h); }, [w, h]);
    await page.waitForTimeout(400);
  };
  await resize(1366, 768);
  const signIn = async (name, pin) => {
    await page.getByRole("button", { name: new RegExp(name) }).click();
    for (const digit of pin) await page.getByRole("button", { name: digit, exact: true }).click();
    await page.locator('nav[aria-label="Main"]').waitFor();
  };
  const nav = () => page.locator('nav[aria-label="Main"]');

  // ---- only the owner ------------------------------------------------------------------------------------------------------------
  await signIn(CASHIER_NAME, CASHIER_PIN);
  assert.equal(await nav().getByRole("button", { name: "Phone view" }).count(), 0, "a cashier does not see Phone view");
  const refused = await page.evaluate(async () => { try { await window.tillbase.getOwnerView(); return "allowed"; } catch (e) { return String(e.message); } });
  assert.notEqual(refused, "allowed", "the backend refuses a cashier too");
  await page.getByRole("button", { name: "Sign out" }).click();
  await signIn(OWNER_NAME, OWNER_PIN);
  await nav().getByRole("button", { name: "Phone view" }).click();
  await page.getByRole("heading", { name: "Phone view", level: 1 }).waitFor();
  log("only the owner sees the page");

  // ---- off by default, switch on --------------------------------------------------------------------------------------------------
  const sw = page.getByRole("switch", { name: "Phone view" });
  assert.equal(await sw.getAttribute("aria-checked"), "false", "off by default");
  assert.equal(await page.getByRole("button", { name: "Make a code" }).isDisabled(), true, "no code while it is off");
  await shot("1-off-1366x768");
  await sw.click();
  await page.waitForFunction(() => document.querySelector('[role=switch]')?.getAttribute("aria-checked") === "true");
  assert.equal(Number(one("SELECT enabled FROM owner_view_config WHERE id = 1")), 1);

  // ---- port and network -------------------------------------------------------------------------------------------------------------
  const port = await freePort();
  const portBox = page.getByLabel("Port number");
  await portBox.fill("80");
  await page.getByRole("button", { name: "Save network settings" }).click();
  await page.getByText(/must be a number from 1024 to 65535/).waitFor();
  await portBox.fill(String(port));
  await page.getByLabel(/Phones on this shop's WiFi/).check();
  await page.getByText(/not encrypted/).waitFor();
  await page.getByRole("button", { name: "Save network settings" }).click();
  await page.getByText("Network settings saved").waitFor();
  assert.deepEqual([Number(one("SELECT port FROM owner_view_config WHERE id = 1")), Number(one("SELECT lan FROM owner_view_config WHERE id = 1"))], [port, 1]);
  let page1 = null;
  for (let i = 0; i < 30 && !page1; i++) { page1 = await fetch(`http://127.0.0.1:${port}/`).catch(() => null); if (!page1) await new Promise((r) => setTimeout(r, 200)); }
  assert.ok(page1 && page1.status === 200, "the phone page answers on the chosen port");
  assert.match(await page1.text(), /Tillbase/, "the app's own server serves the built portal page");
  assert.ok((await fetch(`http://127.0.0.1:${port}/app.js`)).status === 200, "the portal's files are served too");
  await page.getByText(new RegExp(`http://[^ ]+:${port}`)).first().waitFor();
  log(`network: port ${port}, shop WiFi, the page answers`);


  // ---- status, a port already in use, and the outside-access (tunnel) settings ---------------------------------------------------------
  const status = page.getByTestId("ov-status");
  await status.getByText("On and ready for phones.").waitFor();
  await status.getByRole("list", { name: "Addresses for the phone" }).locator("code", { hasText: `:${port}` }).first().waitFor();
  const taken = await freePort();
  const blocker = net.createServer();
  await new Promise((ok) => blocker.listen(taken, "0.0.0.0", ok));
  await portBox.fill(String(taken));
  await page.getByRole("button", { name: "Save network settings" }).click();
  await status.getByText(/could not start/).waitFor();
  await shot("5-problem-1366x768");
  await new Promise((ok) => blocker.close(ok));
  await portBox.fill(String(port));
  await page.getByRole("button", { name: "Save network settings" }).click();
  await status.getByText("On and ready for phones.").waitFor();
  log("status shows the address, and a port that is already used is explained");

  const tunnelBox = page.getByTestId("ov-tunnel");
  await tunnelBox.getByLabel("Tunnel web name").fill("192.168.1.5");
  await tunnelBox.getByRole("button", { name: "Save outside access settings" }).click();
  await tunnelBox.getByRole("alert").waitFor(); // the backend refuses an IP address, in its own words
  await tunnelBox.getByLabel("Tunnel web name").fill("https://Shop.Example.com/");
  await tunnelBox.getByLabel(/Stay signed in for/).fill("100");
  await tunnelBox.getByRole("button", { name: "Save outside access settings" }).click();
  await tunnelBox.getByText(/from 1 to 72/).waitFor();
  await tunnelBox.getByLabel(/Stay signed in for/).fill("12");
  await tunnelBox.getByLabel(/Sign out an unused phone/).fill("30");
  await tunnelBox.getByRole("button", { name: "Save outside access settings" }).click();
  await page.getByText("Outside access settings saved").waitFor();
  assert.equal(one("SELECT tunnel_host FROM owner_view_config WHERE id = 1"), "shop.example.com");
  await tunnelBox.getByLabel("Tunnel web name").waitFor();
  assert.equal(await tunnelBox.getByLabel("Tunnel web name").inputValue(), "shop.example.com", "the cleaned name is shown back");
  await status.getByText("https://shop.example.com").waitFor();
  const viaTunnel = (proto, host = "shop.example.com") => fetch(`http://127.0.0.1:${port}/`, { headers: { "X-Forwarded-For": "203.0.113.5", "X-Forwarded-Host": host, "X-Forwarded-Proto": proto } });
  assert.equal((await viaTunnel("https")).status, 200, "the real server answers as the tunnel host over https");
  assert.equal((await viaTunnel("http")).status, 403, "...and refuses plain http while a tunnel is set");
  assert.equal((await viaTunnel("https", "other.example.com")).status, 421, "...and any other host name");
  await shot("6-tunnel-1366x768");
  await tunnelBox.getByLabel("Tunnel web name").fill("");
  await tunnelBox.getByRole("button", { name: "Save outside access settings" }).click();
  await page.getByText("Saved. Outside access is off").waitFor();
  assert.equal(one("SELECT tunnel_host FROM owner_view_config WHERE id = 1"), null);
  assert.equal((await fetch(`http://127.0.0.1:${port}/`)).status, 200, "with the tunnel off the shop page answers again");
  log("tunnel settings: checked, saved, enforced by the real server, and switched off");

  // ---- a code, its countdown, and a real phone pairing with it ----------------------------------------------------------------------
  await page.getByRole("button", { name: "Make a code" }).click();
  const shown = await page.getByTestId("pairing-code").innerText();
  assert.match(shown, /^\d{3}-\d{3}-\d{3}$/);
  assert.match(await page.locator(".ov-code").innerText(), /Expires in (5:00|4:5\d)/);
  assert.equal(Number(one("SELECT COUNT(*) FROM owner_view_pairings WHERE used_at IS NULL")), 1);
  await shot("2-code-1366x768");
  const wrong = await post(port, "pair", { code: "000000000", deviceName: "Nope" });
  assert.equal(wrong.ok, false, "a wrong code is refused by the real server");
  const paired = await post(port, "pair", { code: shown.replace(/-/g, ""), deviceName: "Synthetic phone" });
  assert.equal(paired.ok, true, "the real phone page can pair with the code on screen");
  await page.getByText("Synthetic phone is connected").waitFor({ timeout: 8000 });
  assert.equal(await page.getByTestId("pairing-code").count(), 0, "the code is put away once used");
  await page.getByRole("list", { name: "Connected phones" }).locator("strong", { hasText: "Synthetic phone" }).waitFor();
  await page.getByText(/never used yet/).waitFor();
  const sess = await post(port, "signIn", { deviceToken: paired.data.deviceToken });
  assert.equal(sess.ok, true);
  const today = await post(port, "salesToday", {}, sess.data.session);
  assert.equal(today.ok, true, "the phone can read today's sales");
  log("a real phone paired with the code on screen and appeared on the list");

  // ---- remove the phone -------------------------------------------------------------------------------------------------------------------------
  await page.getByRole("button", { name: /^Remove Synthetic phone/ }).click();
  await page.getByRole("group", { name: "Confirm removing a phone" }).waitFor();
  await shot("3-remove-confirm-1366x768");
  await page.getByRole("button", { name: "Yes, remove it" }).click();
  await page.getByText("Removed phones (1)").waitFor();
  assert.notEqual(one("SELECT revoked_at FROM owner_view_devices WHERE name = 'Synthetic phone'"), "", "removed on the shop side");
  const after = await post(port, "signIn", { deviceToken: paired.data.deviceToken });
  assert.equal(after.ok, false, "the removed phone can no longer sign in");
  const stale = await post(port, "salesToday", {}, sess.data.session);
  assert.equal(stale.ok, false, "its open session stopped at once");
  log("removing the phone stops its credential and session");

  // ---- switch off ---------------------------------------------------------------------------------------------------------------------------
  await sw.click();
  await page.getByRole("group", { name: "Confirm switching off" }).waitFor();
  await page.getByRole("button", { name: "Yes, switch it off" }).click();
  await page.waitForFunction(() => document.querySelector('[role=switch]')?.getAttribute("aria-checked") === "false");
  let closed = false;
  for (let i = 0; i < 30 && !closed; i++) { closed = await fetch(`http://127.0.0.1:${port}/`).then(() => false, () => true); if (!closed) await new Promise((r) => setTimeout(r, 200)); }
  assert.equal(closed, true, "switching off stops the listener");
  log("switching off stops the listener");

  // ---- phone and desktop layout, 44px targets ----------------------------------------------------------------------------------------------
  await sw.click();
  await page.waitForFunction(() => document.querySelector('[role=switch]')?.getAttribute("aria-checked") === "true");
  await page.getByRole("button", { name: "Make a code" }).click();
  await page.getByTestId("pairing-code").waitFor();
  for (const [w, h] of [[1366, 768], [360, 740]]) {
    await resize(w, h);
    const page_ = page.locator(".ov");
    const sideways = await page_.evaluate((el) => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(sideways <= 0, `no sideways scrolling at ${w}px (${sideways}px)`);
    const small = await page_.evaluate((el) => [...el.querySelectorAll("button, summary, input:not([type=radio]):not([type=checkbox])")].filter((b) => { const r = b.getBoundingClientRect(); return r.width > 0 && r.height < 43.5; }).map((b) => (b.innerText || b.getAttribute("aria-label") || b.tagName).slice(0, 24)));
    assert.deepEqual(small, [], `every control is at least 44px tall at ${w}px`);
    await shot(`4-page-${w}x${h}`);
  }

  // ---- the countdown ends -----------------------------------------------------------------------------------------------------------------
  await page.clock.install({ time: Date.now() });
  await resize(1366, 768);
  await page.getByRole("button", { name: "Make a code" }).click();
  await page.getByTestId("pairing-code").waitFor();
  // The till signs itself out after 5 quiet minutes, so touch the screen half way through the wait.
  await page.clock.runFor("02:30");
  await page.mouse.click(5, 5);
  await page.clock.runFor("02:40");
  await page.getByText("This code has expired.").waitFor();
  assert.equal(await page.getByTestId("pairing-code").count(), 0, "an expired code is not shown any more");
  log("the code countdown ends and the code disappears");

  if (problems.length) throw new Error(problems.join("\n"));
  log("PASSED");
} catch (e) {
  failed = true;
  console.error(e);
  if (shots && page) await page.screenshot({ path: join(shots, "failure.png") }).catch(() => undefined);
} finally {
  await app.close().catch(() => undefined);
  rmSync(tmp, { recursive: true, force: true });
}
if (failed) process.exit(1);
console.log("PASSED: the phone view settings page works in the real app.");
