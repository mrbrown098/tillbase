import { formatMoney } from "./money.js";
import { TILLBASE_FOOTER } from "./branding.js";
import { wallClock } from "./dates.js";
import type { Statement } from "./customers.js";
import type { Receipt as InstallmentReceiptData } from "./installments.js";
import type { Sale } from "./sales.js";
import type { KitchenTicket } from "./orders.js";
import type { Refund } from "./refunds.js";
import type { DayCloseReport } from "./day-close.js";

export interface ReceiptOptions {
  storeName: string;
  currency?: string;
  locale?: string;
  /** Characters per line. 32 suits 58mm printers, 48 suits 80mm printers. */
  width?: number;
  footer?: string;
}


/** "2026-11-18 17:25" on the shop's clock (stored times are UTC). */
function localStamp(iso: string): string {
  if (Number.isNaN(new Date(iso).getTime())) return iso;
  return wallClock(iso).stamp;
}

function row(left: string, right: string, width: number): string {
  const space = Math.max(1, width - left.length - right.length);
  return left + " ".repeat(space) + right;
}


/** What a line is made of, as the parts of it that can be printed on their own lines. */
export interface ItemDetail {
  name: string;
  variantName?: string | null;
  options?: { name: string; qty: number; stock?: { mode: string } }[];
  components?: { slotName: string; name: string; variantName?: string | null; qtyPerUnit: number }[];
}

/**
 * The sale line's stored name has the version and the options joined on ("Item A (L) + Extra A"), which suits
 * lists and reports. On paper they get their own lines, so take them off again. The suffix is rebuilt the way
 * checkout built it, so a name that does not end with it (an old sale, or an item renamed by hand) is left alone.
 */
export function baseItemName(it: ItemDetail): string {
  const opts = it.options ?? [];
  const suffix =
    (it.variantName ? ` (${it.variantName})` : "") +
    (opts.length > 0 ? ` + ${opts.map((c) => (c.qty > 1 ? `${c.name} x ${c.qty}` : c.name)).join(", ")}` : "");
  return suffix && it.name.endsWith(suffix) ? it.name.slice(0, it.name.length - suffix.length) : it.name;
}

/** Break a long line at spaces so nothing is cut off on narrow paper; continuation lines hang under the text. */
function wrapLine(text: string, width: number, hang: string): string[] {
  if (text.length <= width) return [text];
  const out: string[] = [];
  let cur = "";
  for (const word of text.split(" ")) {
    const next = cur === "" ? word : `${cur} ${word}`;
    if (next.length > width && cur !== "") { out.push(cur); cur = hang + word; }
    else cur = next;
    while (cur.length > width) { out.push(cur.slice(0, width)); cur = hang + cur.slice(width); }
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * The version, the chosen options and the contents of a bundle, one per line and indented, in this order.
 * A removal ("No onion", a choice that takes an ingredient out) starts with "-", every other option with "+".
 */
export function itemDetailLines(it: ItemDetail, width: number, indent = "  "): string[] {
  const lines: string[] = [];
  if (it.variantName) lines.push(`${indent}${it.variantName}`);
  for (const o of it.options ?? []) lines.push(`${indent}${o.stock?.mode === "remove" ? "-" : "+"} ${o.name}${o.qty > 1 ? ` x${o.qty}` : ""}`);
  for (const c of it.components ?? []) {
    const what = `${c.name}${c.variantName ? ` (${c.variantName})` : ""}${c.qtyPerUnit > 1 ? ` x${c.qtyPerUnit}` : ""}`;
    lines.push(`${indent}${c.slotName}: ${what}`);
  }
  return lines.flatMap((l) => wrapLine(l, width, indent + "  "));
}

/** Plain-text receipt, ready for a thermal printer or an on-screen preview. */
export function formatReceipt(sale: Sale, opts: ReceiptOptions): string {
  const width = opts.width ?? 32;
  const money = (m: number) => formatMoney(m, opts.currency, opts.locale);
  const line = "-".repeat(width);
  const out: string[] = [];

  out.push(opts.storeName.slice(0, width));
  out.push(line);
  if (sale.orderLabel) out.push(sale.orderLabel);
  out.push(`Receipt: ${sale.receiptNo}`);
  out.push(`Date:    ${localStamp(sale.createdAt)}`);
  if (sale.cashier) out.push(`Cashier: ${sale.cashier}`);
  if (sale.status === "void") out.push("*** VOID ***");
  out.push(line);

  for (const it of sale.items) {
    out.push(...wrapLine(baseItemName(it), width, "  "));
    out.push(...itemDetailLines(it, width));
    out.push(
      row(`  ${it.qty} x ${money(it.unitPriceMinor)}`, money(it.totalMinor), width),
    );
  }

  out.push(line);
  out.push(row("Subtotal", money(sale.subtotalMinor), width));
  if (sale.discountMinor > 0) {
    out.push(row("Discount", `-${money(sale.discountMinor)}`, width));
  }
  if (sale.taxMinor > 0) out.push(row("Tax", money(sale.taxMinor), width));
  out.push(row("TOTAL", money(sale.totalMinor), width));
  for (const p of sale.payments) {
    out.push(row((p.label ?? p.method).toUpperCase(), money(p.amountMinor), width));
  }
  if (sale.onAccountMinor > 0) out.push(row("ON ACCOUNT", money(sale.onAccountMinor), width));
  if (sale.changeMinor > 0) out.push(row("Change", money(sale.changeMinor), width));
  if (sale.customer) {
    const c = sale.customer;
    const pts = (n: number) => `${n} point${n === 1 ? "" : "s"}`;
    out.push(line);
    out.push(`Customer: ${c.name}`.slice(0, width));
    if (sale.pointsRedeemed > 0) out.push(row("Points used", `-${sale.pointsRedeemed}`, width));
    if (sale.pointsEarned > 0) out.push(row("Points earned", `+${sale.pointsEarned}`, width));
    out.push(row("Points balance", pts(c.points), width));
    if (c.owedMinor > 0) out.push(row("You owe", money(c.owedMinor), width));
    if (sale.payments.some((p) => p.label === "wallet") || c.walletMinor > 0) {
      out.push(row("Wallet balance", money(c.walletMinor), width));
    }
  }
  out.push(line);
  out.push(opts.footer ?? "Thank you!"); // the shop's own message
  out.push(TILLBASE_FOOTER); // permanent, added here so no caller can leave it out
  return out.join("\n");
}

const shortDate = (iso: string) => localStamp(iso).slice(0, 10);

/**
 * A customer's account statement as plain text: every sale on account, repayment and write-off, with what
 * they owed afterwards. `width` is 32 for 58mm paper and 48 for 80mm paper.
 */
export function formatStatement(st: Statement, opts: ReceiptOptions & { printedAt?: string }): string {
  const width = opts.width ?? 32;
  const money = (m: number) => formatMoney(m, opts.currency, opts.locale);
  const signed = (m: number) => (m > 0 ? `+${money(m)}` : `-${money(-m)}`);
  const line = "-".repeat(width);
  const out: string[] = [];
  out.push(opts.storeName.slice(0, width));
  out.push("ACCOUNT STATEMENT");
  out.push(line);
  out.push(st.customer.name.slice(0, width));
  if (st.customer.phone) out.push(st.customer.phone.slice(0, width));
  out.push(`Printed ${localStamp(opts.printedAt ?? new Date().toISOString())}`);
  out.push(line);
  if (st.rows.length === 0) out.push("Nothing on account yet.");
  for (const r of st.rows) {
    const label =
      r.kind === "sale" ? `Sale ${r.receiptNo ?? ""}`.trim()
      : r.kind === "repayment" ? `Paid back${r.method ? ` (${r.method})` : ""}`
      : r.kind === "writeoff" ? "Written off"
      : r.kind === "charge" ? "Installment charge"
      : r.kind === "fee" ? "Late fee"
      : r.kind === "fee_waived" ? "Late fee waived"
      : r.kind === "charge_removed" ? "Installment cancelled"
      : `Sale voided ${r.receiptNo ?? ""}`.trim();
    const amount = signed(r.deltaMinor);
    // Two lines per entry so nothing important is cut off on narrow paper: what happened, then the money.
    out.push(`${shortDate(r.at)} ${label}`.slice(0, width));
    out.push(row("", `${amount}   owes ${money(r.balanceMinor)}`, width));
  }
  out.push(line);
  out.push(row("OWES NOW", money(st.owedMinor), width));
  if (st.customer.creditLimitMinor !== null) out.push(row("Credit limit", money(st.customer.creditLimitMinor), width));
  out.push(line);
  out.push(opts.footer ?? "Thank you!"); // the shop's own message
  out.push(TILLBASE_FOOTER); // permanent, added here so no caller can leave it out
  return out.join("\n");
}


const methodLabel: Record<string, string> = { cash: "Cash", card: "Card", bank_transfer: "Bank transfer", other: "Other" };

/**
 * The slip handed over with a refund: which sale it is for, each line returned with its version, options and
 * (for a deal) its contents, the money given back and why. `sale` is the sale the refund belongs to.
 */
export function formatRefundReceipt(refund: Refund, sale: Sale, opts: ReceiptOptions): string {
  const width = opts.width ?? 32;
  const money = (m: number) => formatMoney(m, opts.currency, opts.locale);
  const line = "-".repeat(width);
  const out: string[] = [];
  out.push(opts.storeName.slice(0, width));
  out.push("REFUND");
  out.push(line);
  out.push(`Sale:    ${refund.receiptNo}`);
  out.push(`Date:    ${localStamp(refund.createdAt)}`);
  if (refund.userName) out.push(`By:      ${refund.userName}`);
  out.push(line);
  for (const l of refund.lines) {
    const it = sale.items.find((x) => x.id === l.saleItemId);
    out.push(...wrapLine(it ? baseItemName(it) : l.name, width, "  "));
    if (it) out.push(...itemDetailLines(it, width));
    out.push(row(`  ${l.qty} of ${it?.qty ?? l.qty} returned`, `-${money(l.amountMinor)}`, width));
  }
  out.push(line);
  if (refund.taxMinor > 0) out.push(row("Tax included", money(refund.taxMinor), width));
  out.push(row("REFUNDED", money(refund.amountMinor), width));
  out.push(row("Paid back by", methodLabel[refund.method] ?? refund.method, width));
  if (refund.reference) out.push(`Ref: ${refund.reference}`.slice(0, width));
  if (refund.reason) out.push(...wrapLine(`Reason: ${refund.reason}`, width, "  "));
  out.push(line);
  out.push(opts.footer ?? "Thank you!");
  out.push(TILLBASE_FOOTER);
  return out.join("\n");
}

const orderTypeLabel = { dine_in: "Dine-in", takeaway: "Takeaway", delivery: "Delivery" } as const;

/** The kitchen ticket: only what was newly sent, with add-ons and notes. `width` is 28 on screen, 32 or 48 on paper. */
export function formatKitchenTicket(t: KitchenTicket, opts: { width?: number; /** The word at the top, "KITCHEN" unless the ticket goes to a named printer ("BAR"). */ label?: string } = {}): string {
  const width = opts.width ?? 28;
  const rule = "-".repeat(width);
  const lines = t.items.flatMap((i) => {
    const out = wrapLine(`${i.qty} x ${i.name}`, width, "    ");
    // The version, options and deal contents, then add-ons and the note. Tickets from older screens may lack the new fields.
    out.push(
      ...itemDetailLines(
        {
          name: i.name,
          variantName: i.variant ?? null,
          options: (i.options ?? []).map((o) => ({ name: o.name, qty: o.qty, stock: { mode: o.mode ?? "add" } })),
          components: (i.components ?? []).map((c) => ({ slotName: c.slot, name: c.name, variantName: c.variantName ?? null, qtyPerUnit: c.qty })),
        },
        width,
        "    ",
      ),
    );
    if (i.modifiers.length) out.push(...wrapLine(`    + ${i.modifiers.join(", ")}`, width, "      "));
    if (i.note) out.push(...wrapLine(`    NOTE: ${i.note}`, width, "      "));
    return out;
  });
  return [
    `${(opts.label ?? "KITCHEN").slice(0, 14)}  #${t.token}`,
    `${orderTypeLabel[t.type]}${t.tableLabel ? `  Table ${t.tableLabel}` : ""}`,
    rule,
    ...lines,
    ...(t.note ? [rule, ...wrapLine(`ORDER NOTE: ${t.note}`, width, "  ")] : []),
    rule,
    TILLBASE_FOOTER,
  ].join("\n");
}

/**
 * The end-of-day report as a slip: what was sold, taken off, received by method, and the cash count of each shift.
 * `width` is 32 for 58mm paper and 48 for 80mm paper. The profit lines appear only when the report carries them
 * (the caller leaves them out for staff who may not see profit).
 */
export function formatDayClose(r: DayCloseReport, opts: ReceiptOptions & { printedAt?: string }): string {
  const width = opts.width ?? 32;
  const money = (m: number) => formatMoney(m, opts.currency, opts.locale);
  const line = "-".repeat(width);
  const out: string[] = [];
  out.push(opts.storeName.slice(0, width));
  out.push("DAY CLOSE");
  out.push(line);
  out.push(`Day:     ${r.date}`);
  out.push(`Printed: ${localStamp(opts.printedAt ?? new Date().toISOString())}`);
  out.push(line);
  out.push(row("Sales", String(r.salesCount), width));
  out.push(row("Gross sales", money(r.grossSalesMinor), width));
  if (r.discountsMinor > 0) out.push(row("Discounts", `-${money(r.discountsMinor)}`, width));
  if (r.taxMinor > 0) out.push(row("Tax included", money(r.taxMinor), width));
  out.push(row("Billed", money(r.billedMinor), width));
  if (r.voidCount > 0) out.push(row(`Voided (${r.voidCount})`, `-${money(r.voidedMinor)}`, width));
  if (r.earlierSaleVoids.count > 0) out.push(row(`Earlier voids (${r.earlierSaleVoids.count})`, `-${money(r.earlierSaleVoids.amountMinor)}`, width));
  if (r.refundCount > 0) out.push(row(`Refunds (${r.refundCount})`, `-${money(r.refundedMinor)}`, width));
  out.push(row("NET TAKINGS", money(r.netTakingsMinor), width));
  out.push(line);
  out.push("Received");
  for (const [k, label] of [["cash", "Cash"], ["card", "Card"], ["bank_transfer", "Bank transfer"], ["other", "Other"]] as const) {
    if (r.receivedByMethod[k] !== 0) out.push(row(`  ${label}`, money(r.receivedByMethod[k]), width));
  }
  if (r.onAccountMinor !== 0) out.push(row("  On account", money(r.onAccountMinor), width));
  out.push(line);
  out.push("Cash drawer");
  out.push(row("  Opening", money(r.cash.openingMinor), width));
  out.push(row("  Cash sales", money(r.cash.salesMinor), width));
  out.push(row("  Cash in", money(r.cash.inMinor), width));
  out.push(row("  Cash out", `-${money(r.cash.outMinor)}`, width));
  out.push(row("  Expected", money(r.cash.expectedMinor), width));
  if (r.cash.countedMinor !== null) {
    out.push(row("  Counted", money(r.cash.countedMinor), width));
    out.push(row("  Difference", money(r.cash.varianceMinor ?? 0), width));
  } else {
    out.push("  Not counted yet");
  }
  for (const sh of r.shifts) {
    out.push(`${sh.userName} (${sh.status})`.slice(0, width));
  }
  if (r.profit) {
    out.push(line);
    out.push(row("Cost of goods", money(r.profit.cogsMinor), width));
    out.push(row("Gross profit", money(r.profit.grossProfitMinor), width));
    if (r.profit.costMissing) out.push(...wrapLine("Some items have no cost, so profit is understated.", width, ""));
  }
  if (r.warnings.length > 0) {
    out.push(line);
    for (const w of r.warnings) out.push(...wrapLine(`! ${w}`, width, "  "));
  }
  out.push(line);
  out.push(TILLBASE_FOOTER);
  return out.join("\n");
}


/** The slip handed over when an installment is paid. Only numbers and the shop's own footer: no wording about rules or rights. */
export function formatInstallmentReceipt(r: InstallmentReceiptData, opts: ReceiptOptions): string {
  const width = opts.width ?? 32;
  const money = (m: number) => formatMoney(m, opts.currency, opts.locale);
  const line = "-".repeat(width);
  const out: string[] = [];
  out.push(opts.storeName.slice(0, width));
  out.push("INSTALLMENT RECEIPT");
  out.push(line);
  out.push(row("Receipt", r.payment.receiptNo, width));
  out.push(row("Agreement", r.agreementNumber, width));
  if (r.saleReceiptNo) out.push(row("Sale", r.saleReceiptNo, width));
  out.push(`${localStamp(r.payment.receivedAt)}`);
  out.push(r.customerName.slice(0, width));
  out.push(line);
  for (const c of r.covered) out.push(row(c.label.slice(0, Math.max(1, width - 11)), money(c.amountMinor), width));
  out.push(row(`PAID (${r.payment.method})`, money(r.payment.amountMinor), width));
  if (r.payment.reference) out.push(`Ref ${r.payment.reference}`.slice(0, width));
  out.push(line);
  out.push(row("Paid so far", money(r.paidToDateMinor), width));
  out.push(row("Still to pay", money(r.remainingMinor), width));
  if (r.nextDue) out.push(row(`Next ${r.nextDue.dueDate}`, money(r.nextDue.amountMinor), width));
  else out.push("Paid in full.");
  out.push(line);
  out.push(opts.footer ?? "Thank you!");
  out.push(TILLBASE_FOOTER);
  return out.join("\n");
}
