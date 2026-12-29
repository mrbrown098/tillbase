// Checks the shared responsive layout in the real app on a generated DEMO shop: the sidebar drawer, 44px touch
// targets, tables as cards, one-column forms and no sideways scrolling, at 1280, 900 and 360 px wide.
// The window's 1024px minimum is lifted for the test only (the desktop app keeps it).
//
//   node scripts/e2e-responsive.mjs [--shots dir]

// Needs the app built and SQLite prepared for Electron:
//   npm run build -w @tillbase/core && npm run rebuild -w @tillbase/desktop && npm run build -w @tillbase/desktop
// On Linux without a display it re-runs itself under xvfb-run.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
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

const log = (m) => console.log(`[e2e responsive] ${m}`);
const tmp = mkdtempSync(join(tmpdir(), "tillbase-responsive-e2e-"));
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
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0];
    w.setSize(1440, 1000);
    w.center();
  });
  page.setDefaultTimeout(30_000);
  page.on("console", (m) => m.type() === "error" && problems.push(`console error: ${m.text()}`));
  page.on("pageerror", (e) => problems.push(`page error: ${e.message}`));
  const shot = async (name) => shots && (await page.screenshot({ path: join(shots, `${name}.png`) }));

  const signIn = async (name, pin) => {
    await page.getByRole("button", { name: new RegExp(name) }).click();
    for (const digit of pin) await page.getByRole("button", { name: digit, exact: true }).click();
    await page.locator('nav[aria-label="Main"]').waitFor({ state: "attached", timeout: 5000 });
  };
  page.setDefaultTimeout(6000);
  await signIn(OWNER_NAME, OWNER_PIN);
  const resize = async (w, h) => {
    await app.evaluate(({ BrowserWindow }, [w, h]) => { const win = BrowserWindow.getAllWindows()[0]; win.setMinimumSize(100, 100); win.setContentSize(w, h); }, [w, h]);
    await page.waitForTimeout(400);
  };
  const sideways = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const mainSideways = () => page.evaluate(() => { const m = document.querySelector("main.main"); return m.scrollWidth - m.clientWidth; });
  const smallTargets = () => page.evaluate(() => [...document.querySelectorAll("button, select, input:not([type=checkbox]):not([type=radio]):not([type=range])")].filter((el) => { const b = el.getBoundingClientRect(); const cs = getComputedStyle(el); return b.width > 0 && cs.visibility !== "hidden" && el.closest("nav.rail") === null && b.height < 43.5; }).map((el) => `${el.tagName} "${(el.innerText || el.getAttribute("aria-label") || el.placeholder || "").slice(0, 24)}" ${Math.round(el.getBoundingClientRect().height)}px`));
  const openTab = async (name) => {
    const rail = page.locator('nav[aria-label="Main"]');
    if (await page.locator(".topbar").isVisible()) {
      const toggle = page.getByRole("button", { name: "Menu", exact: true });
      if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
      await page.waitForTimeout(250);
    }
    await rail.getByRole("button", { name }).click();
    await page.waitForTimeout(250);
  };
  const tabs = ["Home", "Checkout", "Orders", "Customers", "Shift", "Sales", "Menu and stock", "Purchases", "Supplier orders", "Running costs", "Team", "Settings"];

  // ---- wide: sidebar visible, no top bar, mouse sizes stay compact ------------------------------------------------
  await resize(1280, 720);
  assert.equal(await page.locator(".topbar").isVisible(), false, "no top bar on a wide window");
  assert.equal(await page.locator("nav.rail").isVisible(), true, "sidebar visible on a wide window");
  await openTab("Menu and stock");
  const teal = await page.getByRole("tab", { name: "Menu items" }).evaluate((el) => getComputedStyle(el).backgroundColor);
  assert.equal(teal, "rgb(15, 118, 110)", "the selected tab uses the brand teal");
  await shot("1-wide-products");

  // ---- narrow: drawer ------------------------------------------------------------------------------------------------
  await resize(360, 740);
  assert.equal(await page.locator(".topbar").isVisible(), true, "top bar with a Menu button on a narrow window");
  const rail = page.locator("nav.rail");
  assert.equal(await rail.evaluate((el) => getComputedStyle(el).visibility), "hidden", "closed drawer is out of the tab order");
  const toggle = page.getByRole("button", { name: "Menu", exact: true });
  assert.equal(await toggle.getAttribute("aria-expanded"), "false");
  await toggle.click();
  assert.equal(await toggle.getAttribute("aria-expanded"), "true");
  await page.waitForTimeout(300);
  await shot("2-drawer-open");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  assert.equal(await toggle.getAttribute("aria-expanded"), "false", "Escape closes the drawer");
  await toggle.click();
  await page.waitForTimeout(250);
  await page.getByRole("button", { name: "Close menu" }).click({ position: { x: 340, y: 400 } });
  await page.waitForTimeout(300);
  assert.equal(await toggle.getAttribute("aria-expanded"), "false", "tapping outside closes the drawer");
  log("drawer opens, closes with Escape and a tap outside");

  // ---- narrow: every screen fits, targets are 44px -------------------------------------------------------------------
  const problemsFound = [];
  for (const name of tabs) {
    await openTab(name).catch(() => undefined);
    const exists = (await page.locator("main.main h1, main.main h2").count()) > 0;
    if (!exists) continue;
    const x = await sideways();
    const mx = await mainSideways();
    const small = await smallTargets();
    log(`${name}: page sideways ${x}px, main sideways ${mx}px, targets under 44px: ${small.length}`);
    if (x > 1 || mx > 1) problemsFound.push(`${name} scrolls sideways (${Math.max(x, mx)}px)`);
    if (small.length) problemsFound.push(`${name} has small targets: ${small.slice(0, 4).join("; ")}`);
    await shot(`3-narrow-${name.replace(/\W+/g, "-").toLowerCase()}`);
  }
  assert.deepEqual(problemsFound, [], "every screen fits at 360px with 44px targets");

  // ---- narrow: tables are cards, forms are one column ------------------------------------------------------------------
  await openTab("Menu and stock");
  const cell = page.locator("table.table tbody td[data-label]").first();
  await cell.waitFor();
  assert.equal(await cell.evaluate((el) => getComputedStyle(el).display), "flex", "table cells are stacked as a card");
  assert.ok(["Name", "NAME"].includes((await cell.getAttribute("data-label")) ?? ""), "the first cell says it is the name");
  await shot("4-table-cards");
  await page.getByRole("button", { name: /^Add (menu item|item|product)/ }).click();
  const dlg = page.getByRole("dialog");
  const widths = await dlg.locator("input:not([type=checkbox])").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().width)));
  assert.ok(widths.length > 3 && widths.every((w) => w >= 200), `form fields are one wide column: ${widths}`);
  assert.equal(await dlg.evaluate((el) => el.scrollWidth - el.clientWidth), 0, "dialog does not scroll sideways");
  await shot("5-form-one-column");
  await page.keyboard.press("Escape");

  // ---- tablet width ----------------------------------------------------------------------------------------------------
  await resize(900, 700);
  assert.equal(await page.locator(".topbar").isVisible(), true, "drawer mode at 900px");
  await resize(901, 700);
  assert.equal(await page.locator(".topbar").isVisible(), false, "sidebar mode at 901px");
  assert.deepEqual(problems, [], "no page errors");
  log("PASSED");
} catch (e) {
  failed = true;
  console.error(e);
  if (page) await page.screenshot({ path: join(shots ?? tmp, "failure.png") }).catch(() => undefined);
} finally {
  await app.close().catch(() => undefined);
  rmSync(tmp, { recursive: true, force: true });
}
if (failed || problems.length) {
  for (const p of problems) console.error(p);
  process.exit(1);
}
console.log("PASSED: responsive layout works in the real app.");
