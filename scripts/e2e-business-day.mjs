// Checks that screens follow the SHOP's clock (time zone and day cut-off from the business profile), not the computer's,
// in the real app on a generated DEMO shop: Home's date and greeting, and the Sales list of today. Synthetic data only.
//
//   node scripts/e2e-business-day.mjs [--shots dir]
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

const log = (m) => console.log(`[e2e business-day] ${m}`);
const tmp = mkdtempSync(join(tmpdir(), "tillbase-bday-e2e-"));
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


const env = { ...process.env, TILLBASE_DB: dbFile };
delete env.ELECTRON_RUN_AS_NODE;
delete env.VITE_DEV_SERVER_URL;
const launchArgs = ["."];
if (process.platform === "linux") launchArgs.push("--no-sandbox", "--disable-gpu");



const problems = [];

const app = await electron.launch({ executablePath: electronBinary, args: launchArgs, cwd: join(root, "packages", "desktop"), env, timeout: 60_000 });
let failed = false;
let page;
try {
  page = await app.firstWindow();
  page.setDefaultTimeout(6000);
  page.on("console", (m) => m.type() === "error" && problems.push(`console error: ${m.text()}`));
  page.on("pageerror", (e) => problems.push(`page error: ${e.message}`));
  await app.evaluate(({ BrowserWindow }) => { const win = BrowserWindow.getAllWindows()[0]; win.setMinimumSize(100, 100); win.setContentSize(1366, 768); });
  const signIn = async (name, pin) => {
    await page.getByRole("button", { name: new RegExp(name) }).click();
    for (const digit of pin) await page.getByRole("button", { name: digit, exact: true }).click();
    await page.locator('nav[aria-label="Main"]').waitFor();
  };
  const nav = () => page.locator('nav[aria-label="Main"]');

  // Pick the shop zone that is on a different calendar date from the computer's right now, so a screen that used the
  // computer's clock would show the wrong day.
  const zoneParts = (zone, at) => Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit" }).formatToParts(at).filter((p) => p.type !== "literal").map((p) => [p.type, p.value]));
  const machine = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const zones = ["Pacific/Kiritimati", "Pacific/Pago_Pago"];
  const zone = zones.find((z) => zoneParts(z, new Date()).day !== zoneParts(machine, new Date()).day) ?? zones[0];
  const cutoff = 4;
  const businessDay = (at) => {
    const w = zoneParts(zone, at);
    const base = Date.UTC(Number(w.year), Number(w.month) - 1, Number(w.day));
    return new Date(Number(w.hour) < cutoff ? base - 86_400_000 : base).toISOString().slice(0, 10);
  };
  const expectedDay = businessDay(new Date());
  log(`computer zone ${machine}; shop zone ${zone}, cut-off ${cutoff}; business day ${expectedDay}`);

  await signIn(OWNER_NAME, OWNER_PIN);
  await page.evaluate(([timezone, dayCutoffHour]) => window.tillbase.saveBusinessProfile({ timezone, dayCutoffHour }), [zone, cutoff]);
  await page.getByRole("button", { name: "Sign out" }).click();
  await signIn(OWNER_NAME, OWNER_PIN); // the profile is read fresh at sign-in

  // ---- Home: the shop's day and greeting ------------------------------------------------------------------------------------------
  const wanted = new Date(`${expectedDay}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
  const shown = (await page.locator(".page-head").first().innerText()).replace(/\s+/g, " ").toLowerCase();
  for (const part of wanted.replace(",", "").split(" ")) assert.ok(shown.includes(part.toLowerCase()), `Home shows the shop's day (${wanted}); got: ${shown}`);
  const hour = Number(zoneParts(zone, new Date()).hour);
  const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  assert.ok(shown.includes(greeting.toLowerCase()), `Home greets by the shop's clock (${greeting}); got: ${shown}`);
  log(`Home: ${wanted}, ${greeting}`);

  // ---- Sales: the list of "today" is the shop's business day -----------------------------------------------------------------------
  const newest = await page.evaluate(async () => (await window.tillbase.recentSales(1))[0] ?? null);
  await nav().getByRole("button", { name: "Sales" }).click();
  await page.getByRole("heading", { name: "Sales", level: 1 }).waitFor();
  if (newest) {
    const belongs = businessDay(new Date(newest.createdAt)) === expectedDay;
    await page.waitForTimeout(500);
    const listed = await page.locator("tr", { hasText: newest.receiptNo }).count();
    assert.equal(listed > 0, belongs, "Sales lists a sale under Today exactly when it belongs to the shop's current business day");
  }
  log("Sales follows the shop's business day");
} catch (e) {
  failed = true;
  console.error(e);
} finally {
  await app.close().catch(() => undefined);
  rmSync(tmp, { recursive: true, force: true });
}
if (problems.length) {
  failed = true;
  for (const p of problems) console.error(p);
}
if (failed) process.exit(1);
log("all checks passed");
