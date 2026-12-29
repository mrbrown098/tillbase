// Checks the Printers screen in the real app on a generated DEMO shop, with stand-in network printers (plain TCP servers that keep what
// they are sent): who may open it, the main printer with drawer pin and pulse, extra printers, routes, the PDF copy, removal,
// and layout at 360, 1366x768 and 1920x1080. Synthetic data only.
//
//   node scripts/e2e-printers.mjs [--shots dir]
//
// Needs the app built and SQLite prepared for Electron (see e2e-checkout.mjs). Re-runs itself under xvfb-run on Linux.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import net from "node:net";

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

const log = (m) => console.log(`[e2e printers] ${m}`);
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

// Two stand-in printers: plain TCP servers that keep every byte they are sent (a real network printer listens on port 9100 the same way).
const listen = () => new Promise((ok) => {
  const got = [];
  const server = net.createServer((sock) => { const chunks = []; sock.on("data", (d) => chunks.push(d)); sock.on("close", () => got.push(Buffer.concat(chunks))); });
  server.listen(0, "127.0.0.1", () => ok({ server, got, port: server.address().port }));
});
const receipt = await listen();
const kitchen = await listen();
const deadPort = await new Promise((ok) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => ok(p)); }); });
const waitFor = async (fn, what) => { for (let i = 0; i < 60; i++) { if (fn()) return; await new Promise((r) => setTimeout(r, 100)); } throw new Error(`timed out waiting for ${what}`); };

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
  const openPrinters = async () => { await nav().getByRole("button", { name: "Printers" }).click(); await page.getByRole("heading", { name: "Printers", level: 1 }).waitFor(); };

  // ---- cashier: not in the menu, refused by the backend ---------------------------------------------------------------------------------------
  await signIn(CASHIER_NAME, CASHIER_PIN);
  assert.equal(await nav().getByRole("button", { name: "Printers" }).count(), 0, "a cashier has no Printers page");
  const refused = await page.evaluate(async () => { try { await window.tillbase.listPrinters(); return "allowed"; } catch (e) { return String(e.message); } });
  assert.notEqual(refused, "allowed");
  await page.getByRole("button", { name: "Sign out" }).click();
  log("a cashier cannot reach the printers");

  // ---- owner: main printer, with the drawer on pin 5 and a 120 ms pulse -----------------------------------------------------------------------
  await signIn(OWNER_NAME, OWNER_PIN);
  await openPrinters();
  await page.getByLabel("On the network (cable or WiFi)").first().check();
  await page.getByLabel("Printer address").first().fill("127.0.0.1");
  await page.locator(".pr-card").first().getByLabel("Port", { exact: true }).fill(String(receipt.port));
  await page.getByLabel(/Open the drawer when a sale includes cash/).first().check();
  await page.getByLabel("Drawer wired to").first().selectOption("5");
  await page.getByLabel(/Pulse length/).first().fill("10");
  await page.getByRole("button", { name: "Save main printer" }).click();
  await page.getByText("The drawer pulse is a number from 20 to 500").waitFor();
  await page.getByLabel(/Pulse length/).first().fill("120");
  await page.getByRole("button", { name: "Save main printer" }).click();
  await page.getByText("Main printer saved").last().waitFor();
  const saved = await page.evaluate(() => window.tillbase.getPrinter());
  assert.deepEqual([saved.host, saved.port, saved.drawerPin, saved.drawerPulseMs, saved.openDrawer, saved.transport], ["127.0.0.1", receipt.port, 5, 120, true, "network"]);
  await page.getByRole("button", { name: "Test page and open drawer" }).click();
  await waitFor(() => receipt.got.length >= 1, "the test page to reach the stand-in printer");
  const bytes = receipt.got[0];
  assert.ok(bytes.includes(Buffer.from([0x1b, 0x70, 0x01, 60])), "the drawer pulse is ESC p 1 (pin 5) for 120 ms (60 x 2 ms)");
  assert.ok(bytes.includes(Buffer.from([0x1b, 0x40])), "the slip starts with the printer reset");
  await page.getByText(/Sent to the printer/).first().waitFor();
  log("main printer saved; the test page and pin-5 drawer pulse reached the printer");

  // ---- a printer that is not there is explained ----------------------------------------------------------------------------------------------------
  await page.locator(".pr-card").first().getByLabel("Port", { exact: true }).fill(String(deadPort));
  await page.getByRole("button", { name: "Save main printer" }).click();
  await page.getByText("Main printer saved").last().waitFor();
  await page.getByRole("button", { name: "Print a test page" }).click();
  await page.locator(".pr-card").first().getByRole("alert").waitFor();
  await page.locator(".pr-card").first().getByLabel("Port", { exact: true }).fill(String(receipt.port));
  await page.getByRole("button", { name: "Save main printer" }).click();
  await page.getByText("Main printer saved").last().waitFor();
  log("an unreachable printer gives a plain message, not a crash");

  // ---- an extra printer: checks, add, test, edit, duplicate name -------------------------------------------------------------------------------
  await page.getByRole("button", { name: "Add a printer" }).click();
  const dlg = page.getByRole("dialog");
  await dlg.getByLabel("On the network (cable or WiFi)").check();
  await dlg.getByRole("button", { name: "Add printer" }).click();
  await dlg.getByText("Give the printer a name").waitFor();
  await dlg.getByLabel("Name").fill("Kitchen");
  await dlg.getByRole("button", { name: "Add printer" }).click();
  await dlg.getByText(/Type the printer's address/).waitFor();
  await dlg.getByLabel("Printer address").fill("127.0.0.1");
  await dlg.getByLabel("Port", { exact: true }).fill("70000");
  await dlg.getByRole("button", { name: "Add printer" }).click();
  await dlg.getByText(/The port is a number from 1 to 65535/).waitFor();
  await dlg.getByLabel("Port", { exact: true }).fill(String(kitchen.port));
  await dlg.getByLabel("Paper").selectOption("58");
  await dlg.getByRole("button", { name: "Add printer" }).click();
  await page.getByRole("list", { name: "Extra printers" }).locator("strong", { hasText: "Kitchen" }).waitFor();
  await page.getByRole("button", { name: "Test Kitchen" }).click();
  await waitFor(() => kitchen.got.length >= 1, "the kitchen test slip");
  await page.getByRole("button", { name: "Add a printer" }).click();
  await dlg.getByLabel("Name").fill("kitchen");
  await dlg.getByLabel("On the network (cable or WiFi)").check();
  await dlg.getByLabel("Printer address").fill("127.0.0.1");
  await dlg.getByRole("button", { name: "Add printer" }).click();
  await dlg.getByText(/already exists/).waitFor();
  await dlg.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("heading", { name: "Printers", level: 1 }).scrollIntoViewIfNeeded();
  await shot("2-printers-1366x768");
  log("an extra printer is checked, added and tested; a duplicate name is refused in plain words");

  // ---- which printer prints what ---------------------------------------------------------------------------------------------------------------------------
  const kitchenId = (await page.evaluate(() => window.tillbase.listPrinters())).printers.find((p) => p.name === "Kitchen").id;
  await page.getByLabel("Kitchen tickets", { exact: true }).selectOption({ label: "Kitchen" });
  await waitFor(async () => true, "route");
  await page.waitForTimeout(400);
  let lp = await page.evaluate(() => window.tillbase.listPrinters());
  assert.ok(lp.routes.some((r) => r.jobKind === "kitchen" && r.printerId === kitchenId && !r.stationId && !r.categoryId), "kitchen tickets go to the Kitchen printer");
  const categories = await page.evaluate(() => window.tillbase.listCatalogCategories());
  if (categories.length) {
    const c = categories[0];
    await page.getByLabel(c.name, { exact: true }).first().selectOption({ label: "Kitchen" });
    await page.waitForTimeout(400);
    lp = await page.evaluate(() => window.tillbase.listPrinters());
    assert.ok(lp.routes.some((r) => r.jobKind === "kitchen" && r.categoryId === c.id && r.printerId === kitchenId), "a category route is saved");
  }
  await page.getByLabel("Kitchen tickets", { exact: true }).selectOption("");
  await page.waitForTimeout(400);
  lp = await page.evaluate(() => window.tillbase.listPrinters());
  assert.ok(!lp.routes.some((r) => r.jobKind === "kitchen" && !r.categoryId), "choosing the main printer clears the route");
  await page.getByLabel("Kitchen tickets", { exact: true }).selectOption({ label: "Kitchen" });
  await page.waitForTimeout(400);
  log("routes are saved, by kind and by category, and cleared by choosing the main printer");

  // ---- the PDF copy ------------------------------------------------------------------------------------------------------------------------------------------------
  // The box is controlled by the saved setting and changes after the save returns, so click it and read the saved
  // value from the app (Playwright's check()/uncheck() insist the box flips instantly, which depends on timing).
  await page.getByLabel(/Save a PDF copy/).click();
  await page.waitForTimeout(400);
  assert.equal((await page.evaluate(() => window.tillbase.listPrinters())).pdfFallback, true);
  await page.getByLabel(/Save a PDF copy/).click();
  await page.waitForTimeout(400);
  assert.equal((await page.evaluate(() => window.tillbase.listPrinters())).pdfFallback, false);

  // ---- removing a printer takes its routes with it --------------------------------------------------------------------------------------------------------------
  await page.getByRole("button", { name: "Remove Kitchen" }).click();
  await dlg.getByRole("button", { name: "Keep it" }).click();
  await page.getByRole("button", { name: "Remove Kitchen" }).click();
  await dlg.getByRole("button", { name: "Remove printer" }).click();
  await page.getByText("Printer removed").waitFor();
  lp = await page.evaluate(() => window.tillbase.listPrinters());
  assert.equal(lp.printers.length, 0);
  assert.equal(lp.routes.length, 0, "the removed printer's routes are gone");
  log("removal asks first and takes the routes with it");

  // ---- layout and touch targets at three sizes ---------------------------------------------------------------------------------------------------------------
  await page.getByRole("button", { name: "Add a printer" }).waitFor();
  for (const [w, h] of [[1366, 768], [1920, 1080], [360, 740]]) {
    await resize(w, h);
    await nav().getByRole("button", { name: "Printers" }).click().catch(async () => { await page.getByRole("button", { name: "Menu" }).click(); await nav().getByRole("button", { name: "Printers" }).click(); });
    await page.locator(".pr").waitFor();
    await page.waitForTimeout(300);
    const sideways = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(sideways <= 0, `no sideways scrolling at ${w}px (${sideways}px)`);
    await page.getByRole("button", { name: "Add a printer" }).click();
    await page.getByRole("dialog").waitFor();
    for (const scope of [".pr", ".modal"]) {
      const small = await page.locator(scope).first().evaluate((el) => [...el.querySelectorAll("button, select, input:not([type=radio]):not([type=checkbox])")].filter((b) => { const r = b.getBoundingClientRect(); return r.width > 0 && r.height < 43.5; }).map((b) => (b.innerText || b.getAttribute("aria-label") || b.tagName).slice(0, 24)));
      assert.deepEqual(small, [], `every control is at least 44px tall at ${w}px (${scope})`);
    }
    await shot(`3-add-${w}x${h}`);
    await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
    await page.getByRole("heading", { name: "Printers", level: 1 }).scrollIntoViewIfNeeded();
    await shot(`1-printers-${w}x${h}`);
  }
  log("layout fits at 360, 1366x768 and 1920x1080; controls are 44 px");
} catch (e) {
  failed = true;
  console.error(e);
} finally {
  await app.close().catch(() => undefined);
  receipt.server.close(); kitchen.server.close();
  rmSync(tmp, { recursive: true, force: true });
}
if (problems.length) {
  failed = true;
  for (const p of problems) console.error(p);
}
if (failed) process.exit(1);
log("PASSED");
