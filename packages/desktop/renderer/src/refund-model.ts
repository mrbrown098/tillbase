import type { RefundableLine, RefundableSale, RefundInput, RefundMethod } from "../../shared/api";

export const MAX_REASON = 200;
export const MAX_REFUND_REFERENCE = 80;

export const methodWords: Record<RefundMethod, string> = {
  cash: "Cash from the drawer",
  card: "Back to the card",
  bank_transfer: "Bank transfer",
  other: "Another way",
};

/** The quantity typed for each line, as text, keyed by sale item id. */
export type Picks = Record<string, string>;

/** A typed quantity as a number: empty is zero; anything else that is not a number is null. */
export function readQty(text: string | undefined): number | null {
  const t = (text ?? "").trim();
  if (t === "") return 0;
  if (!/^\d+(\.\d{1,3})?$/.test(t)) return null;
  return Number(t);
}

const same = (a: number, b: number) => Math.abs(a - b) < 1e-9;

/** Pick everything that is left on every line. */
export function pickAll(lines: readonly RefundableLine[]): Picks {
  return Object.fromEntries(lines.filter((l) => l.remainingQty > 0).map((l) => [l.saleItemId, String(l.remainingQty)]));
}

/**
 * What the screen can say about the amount without working it out itself. A line refunded in full returns exactly what the
 * backend reported for it; a part of a line is worked out by the backend when the refund is made, so the screen says so.
 */
export function amountSummary(sale: RefundableSale, picks: Picks): { exactMinor: number | null; lines: number } {
  let total = 0;
  let exact = true;
  let lines = 0;
  for (const l of sale.lines) {
    const q = readQty(picks[l.saleItemId]);
    if (q === null || q <= 0) continue;
    lines += 1;
    if (same(q, l.remainingQty)) total += l.remainingMinor;
    else exact = false;
  }
  return { exactMinor: exact && lines > 0 ? total : null, lines };
}

export interface RefundForm {
  picks: Picks;
  reason: string;
  method: RefundMethod;
  reference: string;
  restock: boolean;
}

/** What to send to the backend, or what is wrong in plain words. `requestId` makes a repeated press safe. */
export function buildRefund(sale: RefundableSale, f: RefundForm, requestId: string): { input: RefundInput } | { error: string } {
  const lines: RefundInput["lines"] = [];
  for (const l of sale.lines) {
    const q = readQty(f.picks[l.saleItemId]);
    if (q === null) return { error: `Type the quantity of ${l.name} as a number, for example 1 or 0.5.` };
    if (q <= 0) continue;
    if (q > l.remainingQty + 1e-9) return { error: `Only ${l.remainingQty} of ${l.name} can still be refunded.` };
    lines.push({ saleItemId: l.saleItemId, qty: q });
  }
  if (lines.length === 0) return { error: "Choose at least one item to give back." };
  const reason = f.reason.trim();
  if (!reason) return { error: "Say why. This is kept in the audit log." };
  if (reason.length > MAX_REASON) return { error: `Keep the reason under ${MAX_REASON} characters.` };
  const reference = f.method === "cash" ? "" : f.reference.trim();
  if (reference.length > MAX_REFUND_REFERENCE) return { error: `Keep the reference under ${MAX_REFUND_REFERENCE} characters.` };
  return { input: { saleId: sale.saleId, lines, reason, restock: f.restock, method: f.method, reference: reference || null, requestId } };
}

/** Plain words for what the backend says when a refund is refused. */
export function refundError(raw: string): string {
  const msg = raw.replace(/^Error invoking remote method '[^']*': /, "").replace(/^Error: /, "");
  if (/No shift is open/i.test(msg)) return "Open a shift first. A refund is paid out of the shift that is open now.";
  if (/permission/i.test(msg)) return "Only a manager or the owner can refund. Ask one of them to sign in.";
  return msg;
}
