// Checks the catalogue import screen (docs/catalog-csv.md) in the real app on a generated DEMO shop: template download,
// a file with errors and warnings previewed, "skip bad rows" import, the saved items and sizes, undo of the last import,
// permission (a cashier has no way in), and the layout at 1366x768 and 360 px wide. Synthetic data only.
//
//   node scripts/e2e-catalog-import.mjs [--shots dir]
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

const log = (m) => console.log(`[e2e catalog import] ${m}`);
const tmp = mkdtempSync(join(tmpdir(), "tillbase-catalog-import-e2e-"));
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
const files = mkdtempSync(join(tmpdir(), "tillbase-catalog-files-"));
const app = await electron.launch({ executablePath: electronBinary, args: launchArgs, cwd: join(root, "packages", "desktop"), env, timeout: 60_000 });
let failed = false;
let page;
try {
  page = await app.firstWindow();
  page.setDefaultTimeout(6000);
  page.on("console", (m) => m.type() === "error" && problems.push(`console error: ${m.text()}`));
  page.on("pageerror", (e) => problems.push(`page error: ${e.message}`));
  const shot = async (name) => shots && (await page.screenshot({ path: join(shots, `${name}.png`) }));
  const setEnv = (key, value) => app.evaluate((_, [k, v]) => { process.env[k] = v; }, [key, value]);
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
  const openTab = async (name) => {
    if (await page.locator(".topbar").isVisible()) {
      const toggle = page.getByRole("button", { name: "Menu", exact: true });
      if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
      await page.waitForTimeout(250);
    }
    await page.locator('nav[aria-label="Main"]').getByRole("button", { name }).click();
    await page.waitForTimeout(250);
  };

  // ---- a cashier has no way in -------------------------------------------------------------------------------------------------
  await signIn(CASHIER_NAME, CASHIER_PIN);
  assert.equal(await page.locator('nav[aria-label="Main"]').getByRole("button", { name: "Menu and stock" }).count(), 0, "a cashier does not see Menu and stock");
  const refused = await page.evaluate(async () => { try { await window.tillbase.previewCatalogCsv("item,price\nX,1\n"); return "allowed"; } catch (e) { return String(e.message); } });
  assert.notEqual(refused, "allowed", "the backend refuses a cashier too");
  log("cashier: no menu entry and the backend refuses");
  await page.getByRole("button", { name: "Sign out" }).click();

  // ---- owner: template and export ----------------------------------------------------------------------------------------------
  await signIn(OWNER_NAME, OWNER_PIN);
  await openTab("Menu and stock");
  await page.getByRole("button", { name: "Catalogue import" }).click();
  const dlg = page.getByRole("dialog", { name: "Import or export the catalogue" });
  await dlg.waitFor();
  await dlg.getByText("Nothing has been imported yet.").waitFor();
  const templateFile = join(files, "template.csv");
  await setEnv("TILLBASE_TEST_CSV_SAVE", templateFile);
  await dlg.getByRole("button", { name: "Download template" }).click();
  await dlg.getByText(/Template saved to/).waitFor();
  const template = readFileSync(templateFile, "utf8");
  assert.match(template, /item/i);
  assert.match(template, /option1_name/);
  log("template downloaded");
  await shot("1-start-1366x768");

  // ---- a file with errors and a warning ---------------------------------------------------------------------------------------
  const csv = [
    "item,category,sell_type,option1_name,option1_value,sku,price,cost,notes",
    "Sample Soup,Sample Group > Sample Starters,standard,,,SAMP-1,350.00,100,hello",
    "Sample Tea,Sample Group > Sample Drinks,standard,,,SAMP-2,120.00,30,",
    "Sample Shirt,Sample Shop > Sample Tops,standard,Size,S,SAMP-S,1500,600,",
    "Sample Shirt,,,Size,M,SAMP-M,1600,650,",
    "Sample Shirt,,,Size,L,SAMP-L,1700,700,",
    "Sample Broken,Sample Group,standard,,,SAMP-3,abc,0,",
    "Sample Clash,Sample Group,standard,,,SAMP-1,99,0,",
    "",
  ].join("\n");
  const csvFile = join(files, "synthetic-catalogue.csv");
  writeFileSync(csvFile, csv);
  await setEnv("TILLBASE_TEST_CSV_OPEN", csvFile);
  const countsBefore = Number(one("SELECT COUNT(*) FROM products"));
  await dlg.getByRole("button", { name: "Choose a file to import…" }).click();
  await dlg.getByText("This is a preview. Nothing has been saved yet.").waitFor();
  assert.equal(Number(one("SELECT COUNT(*) FROM products")), countsBefore, "a preview saves nothing");
  const stat = async (label) => Number(await dlg.locator(".stat", { hasText: label }).first().locator(".stat-value").innerText());
  assert.equal(await stat("Rows with a problem"), 2, "two bad rows are counted");
  assert.ok((await stat("Warnings")) >= 1, "the unknown column is a warning");
  assert.equal(await stat("Sizes to add"), 3);
  const importBtn = dlg.getByRole("button", { name: /^Import |Nothing to import/ });
  assert.equal(await importBtn.isDisabled(), true, "import is blocked while problems remain");
  await dlg.getByText(/Row 7|Row 8/).first().waitFor().catch(() => undefined);
  const problemRows = await dlg.locator("tr[data-action=error] td.num").allInnerTexts();
  assert.deepEqual(problemRows.map(Number), [7, 8], "the problem rows are numbered like the spreadsheet");
  assert.match(await dlg.locator("tr[data-action=error]").first().innerText(), /price/i, "the error names the column");
  await dlg.locator(".csv-notes").getByText(/notes/).first().waitFor(); // the unknown column is named in a plain note
  await dlg.getByRole("button", { name: /^Problems/ }).click();
  assert.equal(await dlg.locator("tbody tr").count(), 2, "the problems filter shows the two bad rows only");
  await dlg.getByRole("button", { name: "All rows" }).click();
  assert.equal(await dlg.locator("tbody tr").count(), 7, "all seven rows are listed");
  await shot("2-preview-problems-1366x768");

  // ---- skip the bad rows and import ------------------------------------------------------------------------------------------
  await dlg.getByLabel("Skip the rows with a problem and import the rest").check();
  await dlg.getByRole("button", { name: /^Import / }).waitFor();
  assert.equal(await dlg.getByRole("button", { name: /^Import / }).isDisabled(), false);
  await dlg.getByRole("button", { name: /^Import / }).click();
  await dlg.getByText(/Done\. Your catalogue has been updated/).waitFor();
  assert.equal(Number(one("SELECT COUNT(*) FROM products WHERE name IN ('Sample Soup','Sample Tea','Sample Shirt')")), 3);
  assert.equal(Number(one("SELECT COUNT(*) FROM products WHERE name IN ('Sample Broken','Sample Clash')")), 0, "bad rows left nothing behind");
  assert.equal(Number(one("SELECT COUNT(*) FROM variants v JOIN products p ON p.id = v.product_id WHERE p.name='Sample Shirt'")), 3, "three sizes saved");
  assert.equal(Number(one("SELECT COUNT(*) FROM categories c JOIN categories g ON g.id = c.parent_id WHERE c.name='Sample Starters' AND g.name='Sample Group'")), 1, "Group > Subgroup saved as parent and child");
  log("imported: 3 items, 3 sizes, categories as Group > Subgroup; bad rows left nothing");
  await shot("3-done-1366x768");
  await dlg.getByRole("button", { name: "Back" }).click();

  // ---- last import + undo ----------------------------------------------------------------------------------------------------------
  await dlg.getByText("synthetic-catalogue.csv").waitFor();
  await dlg.getByRole("button", { name: "Undo last import" }).click();
  await shot("4-undo-confirm-1366x768");
  await dlg.getByRole("button", { name: "Yes, undo it" }).click();
  await dlg.getByText(/^Undone\./).waitFor();
  assert.equal(Number(one("SELECT COUNT(*) FROM products WHERE name LIKE 'Sample %'")), 0, "undo removed what the import created");
  assert.equal(await dlg.getByRole("button", { name: "Undo last import" }).count(), 0, "an undone import cannot be undone twice");
  log("undo put the catalogue back");

  // ---- the same screens on a phone and at 1366x768, 44px targets -------------------------------------------------------------
  for (const [w, h] of [[1366, 768], [360, 740]]) {
    await resize(w, h);
    await dlg.getByRole("button", { name: "Choose a file to import…" }).click();
    await dlg.getByText("This is a preview. Nothing has been saved yet.").waitFor();
    await shot(`5-preview-${w}x${h}`);
    const sideways = await dlg.evaluate((el) => el.scrollWidth - el.clientWidth);
    assert.ok(sideways <= 1, `the import window does not scroll sideways at ${w}px (${sideways}px)`);
    const small = await dlg.evaluate((el) => [...el.querySelectorAll("button, input:not([type=checkbox]), select")].filter((b) => { const r = b.getBoundingClientRect(); return r.width > 0 && r.height < 43.5 && !b.closest(".csv-scroll"); }).map((b) => (b.innerText || b.getAttribute("aria-label") || "").slice(0, 24)));
    assert.deepEqual(small, [], `every button in the import window is at least 44px tall at ${w}px`);
    await dlg.getByRole("button", { name: "Cancel" }).click().catch(() => undefined);
    if (await dlg.count()) await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Catalogue import" }).click().catch(async () => { await openTab("Menu and stock"); await page.getByRole("button", { name: "Catalogue import" }).click(); });
    await dlg.waitFor();
  }

  if (problems.length) throw new Error(problems.join("\n"));
  log("PASSED");
} catch (e) {
  failed = true;
  console.error(e);
  if (shots && page) await page.screenshot({ path: join(shots, "failure.png") }).catch(() => undefined);
} finally {
  await app.close().catch(() => undefined);
  rmSync(tmp, { recursive: true, force: true });
  rmSync(files, { recursive: true, force: true });
}
if (failed) process.exit(1);
console.log("PASSED: the catalogue import screen works in the real app.");
