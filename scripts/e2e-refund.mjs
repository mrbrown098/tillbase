// Checks the refund screen in the real app on a generated DEMO shop: only people who may refund see the button, choosing items,
// the reason being required, a part refund and a whole-sale refund by different methods, the money recorded against the open
// shift, the recent refunds list and a slip, and layout at 1366x768 and 360 px. Synthetic data only.
//
//   node scripts/e2e-refund.mjs [--shots dir]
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

const log = (m) => console.log(`[e2e refund] ${m}`);
const tmp = mkdtempSync(join(tmpdir(), "tillbase-refund-e2e-"));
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
  const nav = () => page.locator('nav[aria-label="Main"]');

  // ---- a cashier cannot refund ------------------------------------------------------------------------------------------------
  await signIn(CASHIER_NAME, CASHIER_PIN);
  await nav().getByRole("button", { name: "Sales" }).click().catch(() => undefined);
  if (await nav().getByRole("button", { name: "Sales" }).count()) {
    await page.getByRole("heading", { name: "Sales", level: 1 }).waitFor();
    assert.equal(await page.getByRole("button", { name: /^Refund/ }).count(), 0, "a cashier sees no Refund button");
  }
  const refused = await page.evaluate(async () => { try { const s = await window.tillbase.recentSales(1); await window.tillbase.refundableSale(s[0].id); return "allowed"; } catch (e) { return String(e.message); } });
  assert.notEqual(refused, "allowed", "the backend refuses a cashier too");
  await page.getByRole("button", { name: "Sign out" }).click();
  log("a cashier has no refund button and the backend refuses");

  // ---- owner ---------------------------------------------------------------------------------------------------------------------
  await signIn(OWNER_NAME, OWNER_PIN);
  await nav().getByRole("button", { name: "Sales" }).click();
  await page.getByRole("heading", { name: "Sales", level: 1 }).waitFor();
  const sales = await page.evaluate(async () => (await window.tillbase.recentSales(50)).filter((s) => s.status === "completed").slice(0, 3).map((s) => ({ id: s.id, receiptNo: s.receiptNo, total: s.totalMinor })));
  const [A, B] = sales;
  const info = await page.evaluate((id) => window.tillbase.refundableSale(id), A.id);
  assert.equal(info.allowed, true);
  const first = info.lines[0];
  const rowOf = (no) => page.locator("tr", { hasText: no });
  await rowOf(A.receiptNo).getByRole("button", { name: /^Refund/ }).click();
  const dlg = page.getByRole("dialog", { name: `Refund ${A.receiptNo}` });
  await dlg.getByRole("list", { name: "Items on this sale" }).waitFor();
  assert.equal(await dlg.getByRole("button", { name: "Review the refund" }).isDisabled(), true, "nothing to review until an item is chosen");
  await shot("1-choose-1366x768");

  // a part refund: one unit of the first line (or the whole line when only one was sold)
  const partQty = first.qty > 1 ? "1" : String(first.qty);
  await dlg.getByLabel(`Quantity of ${first.name} to give back`).fill(partQty);
  if (first.qty > 1) await dlg.getByText(/exact amount is worked out when you confirm/).waitFor();
  else await dlg.getByText(/Giving back/).waitFor();
  await dlg.getByRole("button", { name: "Review the refund" }).click();
  await dlg.getByText("Say why. This is kept in the audit log.").waitFor();
  await dlg.getByLabel(/Why is it being refunded/).fill("Synthetic: wrong order");
  await dlg.getByLabel("Bank transfer").check();
  await dlg.getByLabel(/Reference \(optional\)/).fill("SYN-REF-1");
  await dlg.getByLabel("Put the items back in stock").uncheck();
  await dlg.getByRole("button", { name: "Review the refund" }).click();
  await dlg.getByRole("heading", { name: "Check, then confirm" }).waitFor();
  await shot("2-confirm-1366x768");
  const before = Number(one("SELECT COUNT(*) FROM refunds"));
  await dlg.getByRole("button", { name: "Confirm refund" }).click();
  await dlg.getByText(/Refund made:/).waitFor();
  assert.equal(Number(one("SELECT COUNT(*) FROM refunds")), before + 1, "exactly one refund was saved");
  const r1 = sql(`SELECT * FROM refunds WHERE sale_id = '${A.id}' ORDER BY rowid DESC LIMIT 1`)[0];
  assert.equal(r1.method, "bank_transfer");
  assert.equal(r1.reference, "SYN-REF-1");
  assert.equal(r1.reason, "Synthetic: wrong order");
  assert.equal(Number(r1.restock), 0, "not put back in stock, as chosen");
  assert.ok(Number(r1.amount_minor) > 0 && Number(r1.amount_minor) <= A.total);
  assert.equal(r1.shift_id, one("SELECT id FROM shifts WHERE status = 'open'"), "belongs to the open shift");
  assert.equal(Number(one("SELECT COUNT(*) FROM audit_log WHERE action = 'sale.refund'")) >= 1, true, "audited");
  await dlg.getByRole("button", { name: "Print refund slip" }).waitFor();
  await shot("3-done-1366x768");
  await dlg.getByRole("button", { name: "Done" }).click();
  log(`part refund made: ${r1.amount_minor} minor by bank transfer, reference and reason saved, audited`);

  // the list of recent refunds and the slip
  const recent = page.getByRole("region", { name: "Recent refunds" });
  await recent.getByText(r1.receipt_no ?? "R").first().waitFor();
  await recent.getByRole("button", { name: /^Slip/ }).first().click();
  const slip = page.getByRole("dialog", { name: /Refund slip/ });
  await slip.waitFor();
  assert.match(await slip.innerText(), /REFUND|Refund/);
  await slip.getByRole("button", { name: "Close", exact: true }).last().click();

  // the whole sale, by cash, on the second sale
  await rowOf(B.receiptNo).getByRole("button", { name: /^Refund/ }).click();
  const dlg2 = page.getByRole("dialog", { name: `Refund ${B.receiptNo}` });
  await dlg2.getByRole("list", { name: "Items on this sale" }).waitFor();
  await dlg2.getByRole("button", { name: "Refund the whole sale" }).click();
  await dlg2.getByText(/Giving back/).waitFor();
  await dlg2.getByLabel(/Why is it being refunded/).fill("Synthetic: customer left");
  await dlg2.getByText(/drawer of the shift that is open now/).waitFor();
  await dlg2.getByRole("button", { name: "Review the refund" }).click();
  await dlg2.getByRole("button", { name: "Confirm refund" }).click();
  await dlg2.getByText(/Refund made:/).waitFor();
  const sum = Number(one(`SELECT SUM(amount_minor) FROM refunds WHERE sale_id = '${B.id}'`));
  assert.equal(sum, B.total, "a whole-sale refund gives back exactly the sale total");
  await dlg2.getByRole("button", { name: "Done" }).click();
  await rowOf(B.receiptNo).getByRole("button", { name: /^Refund/ }).click();
  await page.getByRole("dialog", { name: `Refund ${B.receiptNo}` }).getByText("Fully refunded").first().waitFor();
  await page.getByRole("dialog", { name: `Refund ${B.receiptNo}` }).getByRole("button", { name: "Cancel" }).click();
  log("whole sale refunded in cash: the total matches and the lines show fully refunded");

  // ---- phone and desktop layout, 44px targets ----------------------------------------------------------------------------------
  for (const [w, h] of [[1366, 768], [360, 740]]) {
    await resize(w, h);
    const C = sales[2];
    await rowOf(C.receiptNo).getByRole("button", { name: /^Refund/ }).click();
    const d = page.getByRole("dialog", { name: `Refund ${C.receiptNo}` });
    await d.getByRole("list", { name: "Items on this sale" }).waitFor();
    await d.getByRole("button", { name: "Refund the whole sale" }).click();
    await shot(`4-form-${w}x${h}`);
    const sideways = await d.evaluate((el) => el.scrollWidth - el.clientWidth);
    assert.ok(sideways <= 1, `the refund window does not scroll sideways at ${w}px (${sideways}px)`);
    const small = await d.evaluate((el) => [...el.querySelectorAll("button, summary, input:not([type=radio]):not([type=checkbox])")].filter((b) => { const r = b.getBoundingClientRect(); return r.width > 0 && r.height < 43.5; }).map((b) => (b.innerText || b.getAttribute("aria-label") || b.tagName).slice(0, 24)));
    assert.deepEqual(small, [], `every control is at least 44px tall at ${w}px`);
    await d.getByRole("button", { name: "Cancel" }).click();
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
console.log("PASSED: the refund screen works in the real app.");
