// Takes payments at the till in the real app on a generated DEMO shop (scripts/demo-db.mjs) and checks the
// saved payments in the SQLite file: a single bank transfer with a reference, a split of cash and bank
// transfer, the plain-words messages, and that every payment button is large enough to tap.
//
//   node scripts/e2e-checkout.mjs [--shots dir]
//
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
/** Synthetic filler items for the long-menu timing. `--items 5000` for the big run. */
const PERF_ITEMS = args.includes("--items") ? Number(args[args.indexOf("--items") + 1]) : 300;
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

const log = (m) => console.log(`[e2e checkout] ${m}`);
const tmp = mkdtempSync(join(tmpdir(), "tillbase-checkout-e2e-"));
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
    await page.locator('nav[aria-label="Main"]').waitFor({ timeout: 4000 }).catch(() => page.getByRole("button", { name: "Sign in" }).click());
    await page.locator('nav[aria-label="Main"]').waitFor();
  };
  await signIn(OWNER_NAME, OWNER_PIN);
  await page.locator('nav[aria-label="Main"]').getByRole("button", { name: "Checkout" }).click();
  if (await page.getByRole("button", { name: "Open a shift" }).count()) {
    await page.getByRole("button", { name: "Open a shift" }).click();
    await page.getByRole("dialog").locator("input").first().fill("100");
    await page.getByRole("dialog").getByRole("button", { name: /Open shift/ }).click();
  }
  const salesBefore = Number(one("SELECT COUNT(*) FROM sales"));

  const addFirstProduct = async () => {
    await page.locator(".tile:not(.tile-out)").first().click();
    await page.getByRole("button", { name: /^Pay / }).click();
    await page.getByRole("dialog").waitFor();
  };
  const lastSale = () => sql("SELECT id, total_minor FROM sales ORDER BY created_at DESC, rowid DESC LIMIT 1")[0];
  const paymentsOf = (id) => sql(`SELECT method, amount_minor, reference FROM payments WHERE sale_id='${id}' ORDER BY rowid`);

  // ---- one bank transfer with a reference -----------------------------------------------------------------------
  await addFirstProduct();
  const dlg = page.getByRole("dialog");
  const methods = dlg.getByRole("group", { name: "Payment method" });
  assert.deepEqual(await methods.getByRole("button").allInnerTexts(), ["Cash", "Card", "Bank transfer", "Other"]);
  for (const b of await methods.getByRole("button").all()) {
    const box = await b.boundingBox();
    assert.ok(box && box.height >= 56 && box.width >= 100, `payment button is large enough to tap (${box?.width}x${box?.height})`);
  }
  assert.equal(await dlg.getByLabel("Reference (optional)").count(), 0, "no reference box for cash");
  await methods.getByRole("button", { name: "Bank transfer" }).click();
  await dlg.getByText(/has reached the shop's account/).waitFor();
  await dlg.getByLabel("Reference (optional)").fill("  TX-4471 Meezan  ");
  await shot("1-bank-transfer");
  await dlg.getByRole("button", { name: "Transfer received — complete sale" }).click();
  await page.getByRole("dialog").waitFor({ state: "detached" }).catch(() => undefined);
  let sale = lastSale();
  assert.equal(Number(one("SELECT COUNT(*) FROM sales")), salesBefore + 1, "one sale was saved");
  assert.deepEqual(paymentsOf(sale.id), [{ method: "bank_transfer", amount_minor: sale.total_minor, reference: "TX-4471 Meezan" }]);
  log("bank transfer with a reference saved correctly");
  await shot("2-receipt-after-transfer");
  await page.keyboard.press("Escape");
  const done = page.getByRole("button", { name: /New sale|Done|Close/ }).first();
  if (await done.count()) await done.click().catch(() => undefined);

  // ---- split: cash first, the rest by bank transfer ---------------------------------------------------------------
  await page.locator(".tile:not(.tile-out)").first().waitFor();
  await addFirstProduct();
  await dlg.getByRole("button", { name: "Split payment" }).click();
  const total = sale.total_minor;
  const part = Math.max(100, Math.floor(total / 2 / 100) * 100);
  await dlg.getByLabel("Amount").fill(String(part / 100));
  await dlg.getByRole("button", { name: "Add cash payment" }).click();
  await dlg.getByText(/Still to pay/).waitFor();
  await dlg.getByRole("group", { name: "Payment method" }).getByRole("button", { name: "Bank transfer" }).click();
  await dlg.getByLabel("Reference (optional)").fill("RAAST 9920");
  await shot("3-split-bank-transfer");
  await dlg.getByRole("button", { name: "Add bank transfer payment" }).click();
  await dlg.getByText(/ref RAAST 9920/).waitFor();
  await dlg.getByText(/Covered/).waitFor();
  await shot("4-split-covered");
  await dlg.getByRole("button", { name: "Complete sale" }).click();
  await page.getByRole("dialog").waitFor({ state: "detached" }).catch(() => undefined);
  sale = lastSale();
  const rows = paymentsOf(sale.id);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].method, "cash");
  assert.equal(rows[1].method, "bank_transfer");
  assert.equal(rows[1].reference, "RAAST 9920");
  assert.equal(rows[0].amount_minor + rows[1].amount_minor, sale.total_minor, "the two payments add up to the bill");
  log("split cash + bank transfer saved correctly");
  assert.equal(Number(one("SELECT COUNT(*) FROM sales")), salesBefore + 2, "two sales in all, none doubled");

  // ---- sizes, options and deals: the selection sheet, on synthetic items made through the real app -------------------------------
  const closeReceipt = async () => {
    const ok = page.getByRole("dialog").getByRole("button", { name: "New sale" });
    if (await ok.count()) await ok.click();
    await page.getByRole("dialog").waitFor({ state: "detached" });
  };
  await closeReceipt(); // the split sale's "Sale complete" window
  const resize = async (w, h) => {
    await app.evaluate(({ BrowserWindow }, [w, h]) => { const win = BrowserWindow.getAllWindows()[0]; win.setMinimumSize(100, 100); win.setContentSize(w, h); }, [w, h]);
    await page.waitForTimeout(400);
  };
  const seeded = await page.evaluate(async (extra) => {
    const t = window.tillbase;
    const mains = await t.saveCatalogCategory({ name: "Sample mains" });
    const drinks = await t.saveCatalogCategory({ name: "Sample drinks" });
    const make = (name, price, categoryId, extra2 = {}) => t.createProduct({ name, priceMinor: price, categoryId, trackStock: false, ...extra2 });
    const bowl = await make("Sample bowl", 0, mains.id);
    for (const [size, price] of [["Small", 40000], ["Regular", 55000], ["Large", 70000]]) await t.saveVariant({ productId: bowl.id, axes: [{ axis: "Size", value: size }], priceMinor: price });
    await t.saveVariant({ productId: bowl.id, axes: [{ axis: "Size", value: "Family" }], priceMinor: 99000, available: false });
    const extras = await t.saveOptionGroup({ name: "Sample extras", mode: "multiple", maxSelect: 2, values: [{ name: "Extra A", priceDeltaMinor: 5000 }, { name: "Extra B", priceDeltaMinor: 0 }, { name: "Extra C", priceDeltaMinor: 3000 }, { name: "Extra D (gone)", priceDeltaMinor: 1000, available: false }] });
    const spice = await t.saveOptionGroup({ name: "Sample spice", mode: "single", required: true, values: [{ name: "Mild" }, { name: "Hot", priceDeltaMinor: 0 }] });
    await t.setItemOptionGroups(bowl.id, [spice.id, extras.id]);
    const main1 = await make("Sample plate 1", 60000, mains.id);
    const main2 = await make("Sample plate 2", 65000, mains.id);
    const cup = await make("Sample cup", 20000, drinks.id);
    const juice = await make("Sample juice", 30000, drinks.id);
    const deal = await make("Sample deal", 90000, mains.id);
    await t.saveBundle(deal.id, { slots: [
      { name: "Plate", choices: [{ productId: main1.id, isDefault: true }, { productId: main2.id, upchargeMinor: 5000 }] },
      { name: "Drink", choices: [{ productId: cup.id, isDefault: true }, { productId: juice.id, upchargeMinor: 8000 }] },
    ] });
    const gone = await t.createProduct({ name: "Sample sold-out item", priceMinor: 10000, categoryId: drinks.id, trackStock: true }, 0);
    for (let i = 0; i < extra; i++) await t.createProduct({ name: `Filler item ${String(i).padStart(4, "0")}`, priceMinor: 10000 + (i % 50) * 100, categoryId: i % 2 ? drinks.id : mains.id, trackStock: false });
    return { bowl: bowl.id, deal: deal.id, gone: gone.id };
  }, PERF_ITEMS);
  log(`made synthetic items: variants, options, a deal and ${PERF_ITEMS} filler items`);

  await page.getByRole("button", { name: "Open a shift" }).count(); // already open
  await page.locator('nav[aria-label="Main"]').getByRole("button", { name: "Home" }).click();
  const t0 = Date.now();
  await page.locator('nav[aria-label="Main"]').getByRole("button", { name: "Checkout" }).click();
  await page.locator(".pos-list .tile").first().waitFor();
  const openMs = Date.now() - t0;
  const rendered = await page.locator(".pos-list .tile").count();
  assert.ok(rendered < 40, `only the visible rows are drawn (${rendered} of ${PERF_ITEMS + 25})`);
  const listLabel = await page.locator(".pos-list").getAttribute("aria-label");
  log(`Checkout opened in ${openMs} ms with ${listLabel}; ${rendered} rows in the page`);

  const searchStart = Date.now();
  await page.locator("input.scan").fill("Filler item 0042");
  await page.waitForFunction(() => document.querySelector(".pos-list")?.getAttribute("aria-label")?.startsWith("Items, 1 shown"));
  const searchMs = Date.now() - searchStart;
  log(`search narrowed to one item in ${searchMs} ms`);
  await page.locator("input.scan").fill("");
  await page.waitForFunction(() => !/^Items, 1 shown/.test(document.querySelector(".pos-list")?.getAttribute("aria-label") ?? ""));

  // the list scrolls without drawing everything
  await page.locator(".pos-list").evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await page.waitForTimeout(150);
  const lastRows = await page.locator(".pos-list .tile .tile-name").allInnerTexts();
  assert.ok(lastRows.length < 40 && lastRows.some((n) => n.startsWith("Filler item") || n.startsWith("Sample")), "scrolled to the end of a long list");
  await page.locator(".pos-list").evaluate((el) => { el.scrollTop = 0; });

  // categories
  await page.getByRole("button", { name: "Sample drinks", exact: true }).click();
  await page.waitForFunction((n) => document.querySelector(".pos-list")?.getAttribute("aria-label") !== `Items, ${n} shown`, PERF_ITEMS + 15);
  const drinkNames = await page.locator(".pos-list .tile .tile-name").allInnerTexts();
  assert.ok(drinkNames.every((n) => /Sample (cup|juice|sold-out)|Filler/.test(n)), `category filter shows only drinks: ${drinkNames.slice(0, 4)}`);
  await page.getByRole("button", { name: "All", exact: true }).click();

  // sold out item is shown, greyed, and cannot be tapped
  await page.locator("input.scan").fill("Sample sold-out");
  const goneTile = page.locator(".pos-list .tile", { hasText: "Sample sold-out item" });
  await goneTile.waitFor();
  assert.equal(await goneTile.isDisabled(), true, "a sold-out item cannot be tapped");
  assert.match(await goneTile.innerText(), /Out of stock/);
  await shot("6-sold-out");

  // variant + options: required choices block the button until chosen
  await page.locator("input.scan").fill("Sample bowl");
  await page.locator(".pos-list .tile", { hasText: "Sample bowl" }).click();
  const sheet = page.getByRole("dialog", { name: "Sample bowl" });
  await sheet.waitFor();
  const addBtn = sheet.getByRole("button", { name: /^Add to sale/ });
  assert.equal(await addBtn.isDisabled(), true, "nothing can be added before the required size is chosen");
  assert.equal(await sheet.getByRole("radio", { name: /Family/ }).isDisabled(), true, "an unavailable size is shown but cannot be chosen");
  await sheet.getByText(/Required/).first().waitFor();
  await shot("7-sheet-empty");
  await sheet.getByRole("radio", { name: /Large/ }).click();
  assert.equal(await addBtn.isDisabled(), true, "still blocked: the spice choice is required");
  await sheet.getByText(/Choose the missing option/).waitFor();
  await sheet.getByRole("radio", { name: /^Hot/ }).click();
  await sheet.getByRole("checkbox", { name: /Extra A/ }).click();
  await sheet.getByRole("checkbox", { name: /Extra C/ }).click();
  assert.equal(await sheet.getByRole("checkbox", { name: /Extra B/ }).isDisabled(), true, "the group's maximum of 2 is enforced");
  assert.equal(await sheet.getByRole("checkbox", { name: /Extra D/ }).isDisabled(), true, "a sold-out option cannot be chosen");
  await sheet.locator(".quote-total strong").waitFor();
  const sheetTotal = await sheet.locator(".quote-total strong").innerText();
  await shot("8-sheet-chosen");
  await addBtn.click();
  await page.locator(".cart-line .cart-notes").first().waitFor();
  const notes = await page.locator(".cart-line .cart-notes").first().innerText();
  assert.match(notes, /Large/);
  assert.match(notes, /Hot/);
  assert.match(notes, /Extra A/);
  const lineTotal = await page.locator(".cart-line .cart-total").first().innerText();
  await page.waitForFunction(() => !/…/.test(document.querySelector(".cart-line .cart-total")?.textContent ?? "…"));
  assert.equal(await page.locator(".cart-line .cart-total").first().innerText(), sheetTotal.replace(/^.*?(?=Rs)/, ""), "the cart shows the same backend price the sheet quoted");
  log(`variant + options line added: ${notes.replace(/\n/g, " · ")} = ${sheetTotal}`);

  // a deal: defaults are preselected, one tap per change
  await page.locator("input.scan").fill("Sample deal");
  await page.locator(".pos-list .tile", { hasText: "Sample deal" }).click();
  const dealSheet = page.getByRole("dialog", { name: "Sample deal" });
  await dealSheet.waitFor();
  await dealSheet.locator(".quote-total strong").waitFor();
  assert.equal(await dealSheet.getByRole("radio", { name: /Sample plate 1/ }).getAttribute("aria-checked"), "true", "the default plate is preselected");
  await dealSheet.getByRole("radio", { name: /Sample juice/ }).click();
  await dealSheet.getByRole("button", { name: /^Add to sale/ }).waitFor();
  await shot("9-deal-sheet");
  await dealSheet.getByRole("button", { name: /^Add to sale/ }).click();
  await page.locator("input.scan").fill("");

  // pay: the sale is priced by the backend and saved with variant, options and deal parts
  const before = Number(one("SELECT COUNT(*) FROM sales"));
  await page.getByRole("button", { name: /^Pay / }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Complete sale" }).click();
  await page.getByRole("dialog").waitFor({ state: "detached" }).catch(() => undefined);
  assert.equal(Number(one("SELECT COUNT(*) FROM sales")), before + 1, "the sale was saved");
  const sid = lastSale().id;
  const lines = sql(`SELECT p.name, si.variant_name, si.options_json, si.unit_price_minor FROM sale_items si JOIN products p ON p.id = si.product_id WHERE si.sale_id='${sid}' ORDER BY si.rowid`);
  const bowlLine = lines.find((l) => l.name === "Sample bowl");
  assert.equal(bowlLine.variant_name, "Large");
  assert.equal(JSON.parse(bowlLine.options_json).length, 3, "spice and two extras were saved on the line");
  assert.equal(bowlLine.unit_price_minor, 70000 + 5000 + 3000, "price = size + paid options (worked out by the backend)");
  assert.ok(Number(one(`SELECT COUNT(*) FROM sale_item_components WHERE sale_item_id IN (SELECT id FROM sale_items WHERE sale_id='${sid}')`)) >= 2, "the deal's parts were saved");
  log("variant + options + deal sale saved with their details");
  await closeReceipt();

  // ---- screenshots at 1366x768 and 360px ----------------------------------------------------------------------------------------
  for (const [w, h] of [[1366, 768], [360, 740]]) {
    await resize(w, h);
    await page.locator("input.scan").fill("Sample");
    await page.waitForTimeout(250);
    await shot(`10-till-${w}x${h}`);
    await page.locator(".pos-list .tile", { hasText: "Sample bowl" }).click();
    const sh = page.getByRole("dialog", { name: "Sample bowl" });
    await sh.getByRole("radio", { name: /Regular/ }).click();
    await sh.getByRole("radio", { name: /^Mild/ }).click();
    await sh.locator(".quote-total strong").waitFor();
    await shot(`11-sheet-${w}x${h}`);
    const sideways = await sh.evaluate((el) => el.scrollWidth - el.clientWidth);
    assert.ok(sideways <= 1, `the selection sheet does not scroll sideways at ${w}px (${sideways}px)`);
    const small = await sh.evaluate((el) => [...el.querySelectorAll("button")].filter((b) => b.getBoundingClientRect().height < 43.5).map((b) => b.innerText.slice(0, 20)));
    assert.deepEqual(small, [], `every button on the sheet is at least 44px tall at ${w}px`);
    await page.keyboard.press("Escape");
  }
  await resize(1366, 768);
  log(`timings: open ${openMs} ms, search ${searchMs} ms (${PERF_ITEMS + 25} items)`);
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
console.log("PASSED: bank transfer and split payments work in the real app.");
