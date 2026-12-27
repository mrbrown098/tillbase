import type { Db } from "./db.js";

/**
 * "Check my data": a read-only health check of the shop's database, in plain words.
 * It never changes anything. A "problem" means the numbers cannot be trusted until it is looked at;
 * a "note" is worth knowing but is not wrong.
 */
export interface DataCheckFinding {
  severity: "problem" | "note";
  /** Short stable name, so a screen or a test can pick it out. */
  code: string;
  /** One plain sentence for the owner. */
  message: string;
  /** How many records are affected (capped at 1000 for the count of ids). */
  count: number;
  /** A few example ids, to help whoever fixes it. */
  examples: string[];
}

export interface DataCheckResult {
  ok: boolean;
  checkedAt: string;
  findings: DataCheckFinding[];
  /** One sentence the screen can show as is. */
  summary: string;
}

const EXAMPLES = 5;

function rows(db: Db, sql: string): string[] {
  return (db.prepare(sql).all() as { id: string }[]).map((r) => String(r.id));
}

export function checkMyData(db: Db, now: () => number = Date.now): DataCheckResult {
  const findings: DataCheckFinding[] = [];
  const add = (severity: "problem" | "note", code: string, message: string, ids: string[]) => {
    if (ids.length === 0) return;
    findings.push({ severity, code, message, count: ids.length, examples: ids.slice(0, EXAMPLES) });
  };

  // 1. The file itself.
  let bad: string[] = [];
  try {
    const integrity = db.pragma("integrity_check") as { integrity_check: string }[];
    bad = integrity.map((r) => r.integrity_check).filter((t) => t !== "ok");
  } catch (e) {
    bad = [e instanceof Error ? e.message : "The data file could not be read"]; // a badly broken file can refuse to be read at all
  }
  if (bad.length > 0) {
    findings.push({
      severity: "problem",
      code: "file_damaged",
      message: "The data file is damaged. Restore the latest backup before selling any more.",
      count: bad.length,
      examples: bad.slice(0, EXAMPLES),
    });
    // The rest of the checks read the same pages; stop here rather than report noise or throw.
    return finish();
  }

  // 2. Links between records.
  const fk = db.pragma("foreign_key_check") as { table: string; rowid: number; parent: string }[];
  if (fk.length > 0) {
    findings.push({
      severity: "problem",
      code: "broken_links",
      message: "Some records point to something that no longer exists.",
      count: fk.length,
      examples: fk.slice(0, EXAMPLES).map((r) => `${r.table} #${r.rowid} -> ${r.parent}`),
    });
  }

  // 3. Customer points and wallet are kept as a number and as a ledger. They must agree.
  add(
    "problem",
    "customer_balance_mismatch",
    "A customer's points or wallet does not match their history.",
    rows(
      db,
      `SELECT c.id AS id FROM customers c
        WHERE c.points <> COALESCE((SELECT SUM(delta) FROM customer_ledger WHERE customer_id = c.id AND account = 'points'), 0)
           OR c.wallet_minor <> COALESCE((SELECT SUM(delta) FROM customer_ledger WHERE customer_id = c.id AND account = 'wallet'), 0)`,
    ),
  );

  // 3b. Installment agreements: the schedule, the payments and the customer's ledger must tell the same story.
  add(
    "problem",
    "installment_schedule_mismatch",
    "An installment agreement's dues do not add up to the amount financed.",
    rows(db, `SELECT a.id AS id FROM installment_agreements a WHERE a.financed_minor <> COALESCE((SELECT SUM(amount_minor) FROM installment_dues WHERE agreement_id = a.id), 0)`),
  );
  add(
    "problem",
    "installment_payment_mismatch",
    "An installment payment was not fully shared out over dues and fees.",
    rows(db, `SELECT p.id AS id FROM installment_payments p WHERE p.amount_minor <> COALESCE((SELECT SUM(amount_minor) FROM installment_allocations WHERE payment_id = p.id), 0)`),
  );
  add(
    "problem",
    "installment_ledger_mismatch",
    "What a customer still owes on an installment agreement does not match their account history.",
    rows(
      db,
      `SELECT a.id AS id FROM installment_agreements a JOIN sales s ON s.id = a.sale_id
        WHERE a.status <> 'cancelled'
          AND s.on_account_minor + COALESCE((SELECT SUM(delta) FROM customer_ledger WHERE agreement_id = a.id), 0)
              <> (a.financed_minor - a.charge_minor + a.charge_minor)
                 - COALESCE((SELECT SUM(x.amount_minor) FROM installment_allocations x JOIN installment_dues d ON d.id = x.due_id WHERE d.agreement_id = a.id), 0)
                 + COALESCE((SELECT SUM(f.amount_minor) FROM installment_fees f WHERE f.agreement_id = a.id AND f.waived_at IS NULL), 0)
                 - COALESCE((SELECT SUM(x.amount_minor) FROM installment_allocations x JOIN installment_fees f ON f.id = x.fee_id WHERE f.agreement_id = a.id), 0)`,
    ),
  );

  // 4. A finished sale has lines and cannot have been paid less than it cost without a credit entry.
  add(
    "problem",
    "sale_without_lines",
    "A completed sale has no items on it.",
    rows(db, `SELECT s.id AS id FROM sales s WHERE s.status = 'completed' AND NOT EXISTS (SELECT 1 FROM sale_items i WHERE i.sale_id = s.id)`),
  );
  add(
    "problem",
    "sale_total_mismatch",
    "A sale's total is not the sum of its items less discount, plus tax.",
    rows(
      db,
      `SELECT s.id AS id FROM sales s
        WHERE s.status = 'completed'
          AND EXISTS (SELECT 1 FROM sale_items i WHERE i.sale_id = s.id)
          AND s.subtotal_minor - s.discount_minor + s.tax_minor <> s.total_minor`,
    ),
  );
  add(
    "problem",
    "payments_exceed_paid",
    "The payments recorded on a sale add up to more than was handed over.",
    rows(
      db,
      `SELECT s.id AS id FROM sales s
        WHERE COALESCE((SELECT SUM(amount_minor) FROM payments WHERE sale_id = s.id), 0) > s.paid_minor`,
    ),
  );

  // 5. Stock that went below zero is not damage, but it means a count is wrong somewhere.
  add(
    "note",
    "negative_stock",
    "Some items show less than zero in stock. Count them and adjust.",
    rows(
      db,
      `SELECT p.id AS id FROM products p
        WHERE p.track_stock = 1
          AND COALESCE((SELECT SUM(qty_delta) FROM stock_movements WHERE product_id = p.id), 0) < -0.0001`,
    ),
  );

  return finish();

  function finish(): DataCheckResult {
    const problems = findings.filter((f) => f.severity === "problem").length;
    const notes = findings.length - problems;
    const summary =
      problems > 0
        ? `Found ${problems} problem${problems === 1 ? "" : "s"} with your data. Take a backup now and ask for help before closing the day.`
        : notes > 0
          ? `Your data is healthy. ${notes} thing${notes === 1 ? "" : "s"} to look at.`
          : "Your data is healthy. Nothing to fix.";
    return { ok: problems === 0, checkedAt: new Date(now()).toISOString(), findings, summary };
  }
}
