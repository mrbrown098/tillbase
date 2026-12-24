// Child process for the crash test. It is killed from outside with SIGKILL, so nothing here ever shuts down cleanly.
// usage: node crash-child.mjs <path to core dist/index.js> <database file> <mode>
import { pathToFileURL } from "node:url";
const [, , distPath, dbPath, mode] = process.argv;
const core = await import(pathToFileURL(distPath).href);
const db = core.openDatabase(dbPath);
const products = new core.ProductService(db);
const sales = new core.SaleService(db, "T1");
const item = products.create({ name: "Item A", priceMinor: 1_000, trackStock: false }).id;

if (mode === "sales") {
  // Sell as fast as possible; announce each sale only after checkout() has returned (committed).
  for (let n = 1; ; n++) {
    sales.checkout({ lines: [{ productId: item, qty: 1 }], payments: [{ method: "cash", amountMinor: 1_000 }] });
    process.stdout.write(`sold ${n}\n`);
  }
} else if (mode === "open-transaction") {
  // Write half a sale and stop in the middle of the transaction.
  db.exec("BEGIN");
  db.prepare(
    `INSERT INTO sales (id, receipt_no, status, subtotal_minor, discount_minor, tax_minor, total_minor, paid_minor, change_minor, created_at)
     VALUES ('half-sale', 'T1-HALF', 'completed', 1000, 0, 0, 1000, 1000, 0, '2026-01-01T00:00:00.000Z')`,
  ).run();
  process.stdout.write("half-written\n");
  setInterval(() => {}, 1000);
}
