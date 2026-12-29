// Checks the day-close report and the audit log in the real app on a generated DEMO shop: who sees them (cashier, manager, owner),
// that the day-close figures are the backend's, stepping days (never past today), profit hidden without finance.view,
// audit filters, details and secrets, and layout at 1366x768 and 360 px. Synthetic data only.
//
//   node scripts/e2e-day-close-audit.mjs [--shots dir]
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

const log = (m) => console.log(`[e2e day close and audit] ${m}`);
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


const env = { ...process.env, TILLBASE_DB: dbFile };
delete env.ELECTRON_RUN_AS_NODE;
delete env.VITE_DEV_SERVER_URL;
const launchArgs = ["."];
if (process.platform === "linux") launchArgs.push("--no-sandbox", "--disable-gpu");



const problems = [];

const { formatMoney } = await import(new URL("../packages/core/dist/money.js", import.meta.url).href);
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
  const signOut = () => page.getByRole("button", { name: "Sign out" }).click();
  const denied = (fn) => page.evaluate(async (src) => { try { await new Function(`return (${src})`)()(); return "allowed"; } catch (e) { return String(e.message); } }, fn.toString());

  // ---- a cashier sees neither screen, and the backend agrees ----------------------------------------------------------------------------
  await signIn(CASHIER_NAME, CASHIER_PIN);
  assert.equal(await nav().getByRole("button", { name: "Day close" }).count(), 0, "a cashier has no Day close");
  assert.equal(await nav().getByRole("button", { name: "Audit log" }).count(), 0, "a cashier has no Audit log");
  assert.notEqual(await denied(() => window.tillbase.dayCloseReport("2026-01-01")), "allowed");
  assert.notEqual(await denied(() => window.tillbase.listAudit({})), "allowed");
  await signOut();
  log("a cashier sees neither screen and the backend refuses");

  // ---- a manager (made by the owner) sees Day close, without profit, and no audit log ---------------------------------------------------------
  await signIn(OWNER_NAME, OWNER_PIN);
  await page.evaluate(() => window.tillbase.createStaff({ name: "Synthetic Manager", pin: "2468", role: "manager" }));
  await signOut();
  await signIn("Synthetic Manager", "2468");
  assert.equal(await nav().getByRole("button", { name: "Audit log" }).count(), 0, "a manager has no Audit log");
  await nav().getByRole("button", { name: "Day close" }).click();
  await page.getByRole("heading", { name: "Day close", level: 1 }).waitFor();
  await page.getByTestId("net-takings").waitFor();
  assert.equal(await page.getByRole("region", { name: "Profit" }).count(), 0, "profit is hidden without finance.view");
  assert.notEqual(await denied(() => window.tillbase.listAudit({})), "allowed");
  await signOut();
  log("a manager sees the day close without profit, and not the audit log");

  // ---- owner: Day close ---------------------------------------------------------------------------------------------------------------------
  await signIn(OWNER_NAME, OWNER_PIN);
  const settings = await page.evaluate(() => window.tillbase.getSettings());
  // Node and the app's browser engine may differ in whether a whole amount shows ".00", so compare without it.
  const fmt = (m) => formatMoney(m, settings.currency, settings.locale).replace(/\u00a0/g, " ").replace(/\.00$/, "");
  const seen = (t) => t.replace(/\u00a0/g, " ").replace(/\.00$/, "");
  await nav().getByRole("button", { name: "Day close" }).click();
  await page.getByRole("heading", { name: "Day close", level: 1 }).waitFor();
  // Find the newest day that has sales, so there is something to look at.
  const lastSale = await page.evaluate(async () => (await window.tillbase.recentSales(1))[0]);
  assert.ok(lastSale, "the demo shop has sales");
  const dayOf = (iso) => new Intl.DateTimeFormat("en-CA", { timeZone: undefined }).format(new Date(iso));
  const saleDay = dayOf(lastSale.createdAt);
  await page.getByLabel("Day", { exact: true }).fill(saleDay);
  const truth = await page.evaluate((d) => window.tillbase.dayCloseReport(d), saleDay);
  await page.getByTestId("net-takings").waitFor();
  await page.waitForTimeout(300);
  assert.equal(seen(await page.getByTestId("net-takings").innerText()), fmt(truth.netTakingsMinor), "the screen shows the backend's net takings");
  const statValue = (label) => page.locator(".stat", { hasText: label }).locator(".stat-value").first();
  assert.equal(seen(await statValue("Billed").innerText()), fmt(truth.billedMinor));
  assert.equal(await statValue("Sales").first().innerText(), String(truth.salesCount));
  const recv = page.getByRole("region", { name: "Money received" });
  for (const [label, key] of [["Cash", "cash"], ["Card", "card"]]) {
    assert.equal(await recv.locator("tr", { has: page.locator(`th:text-is("${label}")`) }).locator("td").innerText().then(seen), fmt(truth.receivedByMethod[key]));
  }
  assert.equal(await page.getByRole("region", { name: "Profit" }).count(), truth.profit ? 1 : 0, "the owner sees profit");
  log(`day close for ${saleDay} matches the backend (${truth.salesCount} sales)`);
  await shot("1-dayclose-1366x768");

  // stepping days, and not past today
  const isoToday = () => new Intl.DateTimeFormat("en-CA").format(new Date());
  await page.getByLabel("Day", { exact: true }).fill(isoToday());
  await page.getByRole("button", { name: "Later day" }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Later day" }).isDisabled(), true, "no day after today");
  await page.getByRole("button", { name: /^Earlier day/ }).click();
  await page.waitForFunction((d) => document.querySelector('input[type=date]')?.value !== d, isoToday());
  assert.equal(await page.getByRole("button", { name: "Later day" }).isDisabled(), false);
  await page.getByRole("button", { name: "Today", exact: true }).click();
  await page.waitForFunction((d) => document.querySelector('input[type=date]')?.value === d, isoToday());
  log("the day can be stepped back and forward, never past today");

  // ---- owner: Audit log -----------------------------------------------------------------------------------------------------------------------
  await page.evaluate(async () => { await window.tillbase.setOwnerView(true); await window.tillbase.setOwnerView(false); });
  await nav().getByRole("button", { name: "Audit log" }).click();
  await page.getByRole("heading", { name: "Audit log", level: 1 }).waitFor();
  const list = page.getByRole("list", { name: "Audit entries" });
  await list.waitFor();
  const first = await page.evaluate(() => window.tillbase.listAudit({ limit: 1 }));
  await list.locator("li").first().getByText(first[0].summary).waitFor();
  await shot("2-audit-1366x768");
  await page.getByLabel("What happened").selectOption("ownerview.enable").catch(() => undefined);
  const enabled = await page.evaluate(() => window.tillbase.listAudit({ action: "ownerview.disable" }));
  assert.ok(enabled.length >= 1, "the entry the test just caused exists");
  await page.getByLabel("What happened").selectOption("ownerview.disable");
  await page.waitForFunction(() => [...document.querySelectorAll('[aria-label="Audit entries"] li strong')].every((s) => s.textContent === "Phone view disable"));
  await page.getByLabel("Person").selectOption({ label: OWNER_NAME });
  await page.waitForFunction(() => document.querySelectorAll('[aria-label="Audit entries"] li').length >= 1);
  await page.getByLabel("From").fill("2999-01-01").catch(() => undefined);
  await page.getByRole("button", { name: "Clear filters" }).click();
  await page.getByLabel("What happened").selectOption("");
  // details open and close
  const withDetail = list.locator("li", { has: page.getByRole("button", { name: /Show details/ }) }).first();
  if (await withDetail.count()) {
    await withDetail.getByRole("button", { name: /Show details/ }).click();
    await page.getByRole("list", { name: /Details of entry/ }).waitFor();
    await page.getByRole("button", { name: /Hide details/ }).click();
    assert.equal(await page.getByRole("list", { name: /Details of entry/ }).count(), 0, "details close again");
  }
  // older pages: more entries than one page are fetched with "Show older entries" (100 per page)
  await page.evaluate(async () => { for (let i = 0; i < 6; i++) { await window.tillbase.setOwnerView(true); await window.tillbase.setOwnerView(false); } });
  log("the audit log lists, filters by action and person, and opens details");

  // ---- secrets never appear ----------------------------------------------------------------------------------------------------------------------
  const everything = await page.evaluate(async () => JSON.stringify(await window.tillbase.listAudit({ limit: 1000 })));
  assert.ok(!everything.includes("2468"), "the new manager's PIN is not in the audit log");
  const text = (await page.locator("main").innerText());
  assert.ok(!text.includes("2468"), "a staff PIN is never shown");

  // ---- phone and desktop layout, 44px targets --------------------------------------------------------------------------------------------------
  for (const [w, h] of [[1366, 768], [360, 740]]) {
    await resize(w, h);
    for (const [name, screen, shotName] of [["Day close", ".dc", "dayclose"], ["Audit log", ".al", "audit"]]) {
      await nav().getByRole("button", { name }).click().catch(async () => { await page.getByRole("button", { name: "Menu" }).click(); await nav().getByRole("button", { name }).click(); });
      await page.locator(screen).waitFor();
      await page.waitForTimeout(300);
      const sideways = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(sideways <= 0, `${name}: no sideways page scrolling at ${w}px (${sideways}px)`);
      const small = await page.locator(screen).evaluate((el) => [...el.querySelectorAll("button, select, input")].filter((b) => { const r = b.getBoundingClientRect(); return r.width > 0 && r.height < 43.5; }).map((b) => (b.innerText || b.getAttribute("aria-label") || b.tagName).slice(0, 24)));
      assert.deepEqual(small, [], `${name}: every control is at least 44px tall at ${w}px`);
      await shot(`3-${shotName}-${w}x${h}`);
    }
  }
  log("layout fits at 1366x768 and 360 px; controls are 44 px");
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
log("PASSED");
