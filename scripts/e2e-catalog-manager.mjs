// Checks the catalogue manager in the real app on a generated DEMO shop: groups and subgroups, putting an item in a group,
// sizes (add, bad price, edit, sold out, archive), archive/restore/duplicate of items, and the layout at 1366x768 and 360 px.
// Synthetic data only.
//
//   node scripts/e2e-catalog-manager.mjs [--shots dir]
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

const log = (m) => console.log(`[e2e catalog manager] ${m}`);
const tmp = mkdtempSync(join(tmpdir(), "tillbase-catalog-manager-e2e-"));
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
  await signIn(OWNER_NAME, OWNER_PIN);
  const made = await page.evaluate(async () => {
    const p = await window.tillbase.createProduct({ name: "Sample Bowl", priceMinor: 50000, trackStock: false });
    await window.tillbase.createProduct({ name: "Sample Plain", priceMinor: 20000, trackStock: false });
    return p.id;
  });
  if (await page.locator(".topbar").isVisible()) await page.getByRole("button", { name: "Menu", exact: true }).click();
  await page.locator('nav[aria-label="Main"]').getByRole("button", { name: "Menu and stock" }).click();
  await page.getByRole("button", { name: "Groups and sizes" }).click();
  const dlg = page.getByRole("dialog", { name: "Catalogue manager" });
  await dlg.waitFor();

  // ---- groups and subgroups ----------------------------------------------------------------------------------------------------
  await dlg.getByRole("tab", { name: "Groups" }).click();
  await dlg.getByLabel("New group or subgroup").fill("Sample Group");
  await dlg.getByRole("button", { name: "Add", exact: true }).click();
  await dlg.getByRole("list", { name: "Groups" }).locator("strong", { hasText: "Sample Group" }).waitFor();
  await dlg.getByLabel("New group or subgroup").fill("Sample Sub");
  await dlg.getByLabel("Inside").selectOption({ label: "Sample Group (as a subgroup)" });
  await dlg.getByRole("button", { name: "Add", exact: true }).click();
  await dlg.getByRole("list", { name: "Groups" }).locator("strong", { hasText: "Sample Sub" }).waitFor();
  assert.equal(Number(one("SELECT COUNT(*) FROM categories c JOIN categories g ON g.id = c.parent_id WHERE c.name='Sample Sub' AND g.name='Sample Group'")), 1, "the subgroup sits under its group");
  await dlg.getByRole("button", { name: /^Rename Sample Sub/ }).click();
  await dlg.getByLabel("New name for Sample Sub").fill("Sample Mains");
  await dlg.getByRole("button", { name: "Save", exact: true }).click();
  await dlg.getByRole("list", { name: "Groups" }).locator("strong", { hasText: "Sample Mains" }).waitFor();
  assert.equal(Number(one("SELECT COUNT(*) FROM categories WHERE name='Sample Mains'")), 1, "renamed");
  await dlg.getByRole("button", { name: /^Hide Sample Mains/ }).click();
  await dlg.getByText("Hidden").waitFor();
  assert.equal(Number(one("SELECT active FROM categories WHERE name='Sample Mains'")), 0, "hidden, not deleted");
  await dlg.getByRole("button", { name: /^Show Sample Mains/ }).click();
  await dlg.getByText("Hidden").waitFor({ state: "detached" });
  await shot("1-groups-1366x768");
  log("groups: add, subgroup, rename, hide and show");

  // ---- an item in a group, with sizes ------------------------------------------------------------------------------------------
  await dlg.getByRole("tab", { name: "Items" }).click();
  await dlg.getByLabel("Search").fill("Sample Bowl");
  await dlg.getByRole("button", { name: /^Edit Sample Bowl/ }).click();
  await dlg.getByRole("heading", { name: "Sample Bowl" }).waitFor();
  await dlg.getByLabel("Group").selectOption({ label: "Sample Group > Sample Mains" });
  await page.waitForFunction(() => true);
  await page.waitForTimeout(300);
  assert.equal(one(`SELECT c.name FROM products p JOIN categories c ON c.id = p.category_id WHERE p.id='${made}'`), "Sample Mains", "the item is in the subgroup");

  await dlg.getByRole("button", { name: "Add a size" }).click();
  await dlg.getByLabel("Name", { exact: true }).fill("Small");
  await dlg.getByLabel("Price", { exact: true }).fill("abc");
  await dlg.getByRole("button", { name: "Save size" }).click();
  await dlg.getByText(/Enter the price as a number/).waitFor();
  assert.equal(Number(one(`SELECT COUNT(*) FROM variants WHERE product_id='${made}'`)), 0, "a bad price saves nothing");
  await dlg.getByLabel("Price", { exact: true }).fill("400");
  await dlg.getByRole("button", { name: "Save size" }).click();
  await dlg.getByRole("list", { name: "Sizes" }).locator("strong", { hasText: "Small" }).waitFor();
  await dlg.getByRole("button", { name: "Add a size" }).click();
  await dlg.getByLabel("Name", { exact: true }).fill("Large");
  await dlg.getByLabel("Price", { exact: true }).fill("700.50");
  await dlg.getByLabel("SKU (optional)").fill("SAMP-L");
  await dlg.getByRole("button", { name: "Save size" }).click();
  await dlg.getByRole("list", { name: "Sizes" }).locator("strong", { hasText: "Large" }).waitFor();
  assert.equal(Number(one(`SELECT price_minor FROM variants WHERE product_id='${made}' AND name='Large'`)), 70050, "price saved in minor units");
  await shot("2-item-sizes-1366x768");

  await dlg.getByRole("button", { name: /^Edit Small/ }).click();
  await dlg.getByLabel("Price", { exact: true }).fill("425");
  await dlg.getByRole("button", { name: "Save size" }).click();
  await dlg.getByText(/Rs\s*425\.00|425\.00/).first().waitFor();
  assert.equal(Number(one(`SELECT price_minor FROM variants WHERE product_id='${made}' AND name='Small'`)), 42500, "size price edited");
  await dlg.getByRole("button", { name: /^Sold out Large/ }).click();
  await dlg.getByText(/Sold out$/).first().waitFor();
  assert.equal(Number(one(`SELECT available FROM variants WHERE product_id='${made}' AND name='Large'`)), 0, "marked sold out");
  await dlg.getByRole("button", { name: /^Archive Small/ }).click();
  await dlg.getByText(/Archived/).first().waitFor();
  assert.equal(Number(one(`SELECT active FROM variants WHERE product_id='${made}' AND name='Small'`)), 0, "a size is archived, not deleted");
  await dlg.getByRole("button", { name: /^Restore Small/ }).click();
  await dlg.getByRole("button", { name: /^Archive Small/ }).waitFor();
  log("item: group, sizes added, bad price refused, edited, sold out, archived and restored");

  // ---- archive / restore / duplicate -------------------------------------------------------------------------------------------
  await dlg.getByRole("button", { name: "← Back to the list" }).click();
  await dlg.getByRole("button", { name: /^Duplicate Sample Bowl/ }).click();
  await dlg.getByLabel("Name of the copy").fill("Sample Bowl copy");
  await dlg.getByRole("button", { name: "Make a copy" }).click();
  await dlg.getByLabel("Search").fill("Sample Bowl copy");
  await dlg.getByRole("button", { name: /^Edit Sample Bowl copy/ }).waitFor();
  const copyId = one("SELECT id FROM products WHERE name='Sample Bowl copy'");
  assert.equal(Number(one(`SELECT COUNT(*) FROM variants WHERE product_id='${copyId}'`)), 2, "the copy has the sizes");
  assert.equal(Number(one(`SELECT COUNT(*) FROM variants WHERE product_id='${made}'`)), 2, "the original is untouched");
  await dlg.getByRole("button", { name: /^Archive Sample Bowl copy/ }).click();
  await dlg.getByRole("button", { name: /^Edit Sample Bowl copy/ }).waitFor({ state: "detached" });
  assert.equal(Number(one(`SELECT active FROM products WHERE id='${copyId}'`)), 0, "archived, not deleted");
  await dlg.getByLabel("Show archived").check();
  await dlg.getByRole("button", { name: /^Restore Sample Bowl copy/ }).click();
  await dlg.getByRole("button", { name: /^Archive Sample Bowl copy/ }).waitFor();
  assert.equal(Number(one(`SELECT active FROM products WHERE id='${copyId}'`)), 1, "restored");
  log("duplicate with sizes, archive and restore");

  // ---- phone and desktop layout, 44px targets ----------------------------------------------------------------------------------
  for (const [w, h] of [[1366, 768], [360, 740]]) {
    await resize(w, h);
    await dlg.getByLabel("Search").fill("Sample");
    await shot(`3-list-${w}x${h}`);
    for (const view of ["list", "item"]) {
      if (view === "item") { await dlg.getByRole("button", { name: /^Edit Sample Bowl$/ }).click(); await dlg.getByRole("heading", { name: "Sample Bowl" }).waitFor(); await dlg.getByRole("button", { name: "Add a size" }).click(); await shot(`4-item-${w}x${h}`); }
      const sideways = await dlg.evaluate((el) => el.scrollWidth - el.clientWidth);
      assert.ok(sideways <= 1, `the manager does not scroll sideways at ${w}px, ${view} view (${sideways}px)`);
      const small = await dlg.evaluate((el) => [...el.querySelectorAll("button, select, input:not([type=checkbox])")].filter((b) => { const r = b.getBoundingClientRect(); return r.width > 0 && r.height < 43.5; }).map((b) => (b.innerText || b.getAttribute("aria-label") || b.tagName).slice(0, 24)));
      assert.deepEqual(small, [], `every control is at least 44px tall at ${w}px, ${view} view`);
    }
    await dlg.getByRole("button", { name: "Cancel" }).click();
    await dlg.getByRole("button", { name: "← Back to the list" }).click();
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
}
if (failed) process.exit(1);
console.log("PASSED: the catalogue manager works in the real app.");
