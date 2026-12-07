import type { BundlePick, PosCategory, PosItem, PosOptionGroup, Quote, QuoteSelection } from "../../../shared/api";

/**
 * Logic for the till's item list, selection sheet and cart. Nothing here works out a price: every amount the till
 * charges or shows as a total comes from the backend's quote (api.quoteItem). The guides below only decide which
 * buttons to enable and which hints to show; the backend still checks every choice.
 */

/** One line of the sale as the screen holds it. */
export interface CartLine {
  key: string;
  item: PosItem;
  variantId: string | null;
  options: QuoteSelection[];
  components: BundlePick[];
  qty: number;
  discountMinor: number;
  /** The backend's price for exactly this qty and discount, or null while it is being asked. */
  quote: Quote | null;
  /** Which qty and discount `quote` (or `quoteError`) belongs to. */
  quoteFor: string | null;
  /** A plain-words problem from the backend, or null. */
  quoteError: string | null;
}

export const quoteSignature = (qty: number, discountMinor: number) => `${qty}|${discountMinor}`;

/** Lines with the same item, variant, options and bundle picks are one line with a bigger quantity. */
export function selectionKey(productId: string, variantId: string | null, options: QuoteSelection[], components: BundlePick[]): string {
  const o = options
    .map((s) => `${s.groupId}:${s.valueId}:${s.qty ?? 1}`)
    .sort()
    .join(",");
  const c = components
    .map((p) => `${p.slotId}:${p.choiceId}`)
    .sort()
    .join(",");
  return `${productId}#${variantId ?? ""}#${o}#${c}`;
}

/** Whether the item can be tapped, and the words to show when it cannot. */
export function soldOutState(item: PosItem): { out: boolean; reason: string | null } {
  if (!item.available) return { out: true, reason: item.unavailableReason ? capitalise(item.unavailableReason) : "Sold out" };
  if (item.trackStock && item.stock <= 0 && !item.hasVariants && !item.bundle) return { out: true, reason: "Out of stock" };
  return { out: false, reason: null };
}

const capitalise = (s: string) => (s === "" ? s : s[0]!.toUpperCase() + s.slice(1));

/** An item needs the selection sheet when there is anything to choose. */
export function needsSelection(item: PosItem): boolean {
  return item.hasVariants || item.optionGroups.length > 0 || item.bundle !== null;
}

/** How much of a product is already in the sale, across all its variants and options. */
export function unitsInCart(cart: CartLine[], productId: string): number {
  return cart.reduce((n, l) => (l.item.id === productId ? n + l.qty : n), 0);
}

/** The words under a cart line: variant, chosen options and what is in a deal. Names only, no money. */
export function describeLine(line: Pick<CartLine, "item" | "variantId" | "options" | "components">): string[] {
  const out: string[] = [];
  if (line.variantId) {
    const v = line.item.variants.find((x) => x.id === line.variantId);
    if (v) out.push(v.name);
  }
  for (const s of line.options) {
    const g = line.item.optionGroups.find((x) => x.id === s.groupId);
    const v = g?.values.find((x) => x.id === s.valueId);
    if (v) out.push(s.qty && s.qty > 1 ? `${s.qty} × ${v.name}` : v.name);
  }
  const slots = line.item.bundle?.slots ?? [];
  for (const p of line.components) {
    const slot = slots.find((s) => s.id === p.slotId);
    const choice = slot?.choices.find((c) => c.id === p.choiceId);
    if (slot && choice) out.push(`${slot.name}: ${choice.name}`);
  }
  return out;
}

/** What the sale sends to the backend for one line. The unit price is the quote's, as a check against a stale screen. */
export function toCheckoutLine(l: CartLine) {
  return {
    productId: l.item.id,
    qty: l.qty,
    discountMinor: l.discountMinor,
    variantId: l.variantId,
    ...(l.options.length ? { options: l.options } : {}),
    ...(l.components.length ? { components: l.components } : {}),
    ...(l.quote ? { unitPriceMinor: l.quote.unitPriceMinor } : {}),
  };
}

/** True when every line has the backend's current price. */
export function allQuoted(cart: CartLine[]): boolean {
  return cart.every((l) => l.quote !== null && l.quoteError === null && l.quoteFor === quoteSignature(l.qty, l.discountMinor));
}

/** The sale's totals, added up from the backend's quotes. Null while any line is waiting for its price. */
export function totalsFromQuotes(cart: CartLine[]): { subtotal: number; discount: number; tax: number; total: number } | null {
  if (!allQuoted(cart)) return null;
  let subtotal = 0;
  let discount = 0;
  let tax = 0;
  let total = 0;
  for (const l of cart) {
    const q = l.quote!;
    subtotal += q.grossMinor;
    discount += q.discountMinor;
    tax += q.taxMinor;
    total += q.totalMinor;
  }
  return { subtotal, discount, tax, total };
}

// ---- finding items ----------------------------------------------------------------------------------------------

/** Ids of a category and every category below it. */
export function categoryAndDescendants(categories: PosCategory[], id: string): Set<string> {
  const out = new Set<string>([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const c of categories) if (c.parentId && out.has(c.parentId) && !out.has(c.id)) (out.add(c.id), (grew = true));
  }
  return out;
}

const norm = (s: string | null | undefined) => (s ?? "").toLowerCase();

/** Every word typed must appear in the name, SKU or barcode of the item or one of its variants. */
export function matchesQuery(item: PosItem, query: string): boolean {
  const words = norm(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const hay = [item.name, item.sku, item.barcode, ...item.variants.flatMap((v) => [v.name, v.sku, v.barcode])].map(norm).join(" \n ");
  return words.every((w) => hay.includes(w));
}

export function filterItems(items: PosItem[], categories: PosCategory[], query: string, categoryId: string | null): PosItem[] {
  const allowed = categoryId ? categoryAndDescendants(categories, categoryId) : null;
  return items.filter((i) => (!allowed || (i.categoryId !== null && allowed.has(i.categoryId))) && matchesQuery(i, query));
}

/** A scanned code that is exactly an item's or a variant's barcode or SKU. */
export function findByCode(items: PosItem[], code: string): { item: PosItem; variantId: string | null } | null {
  const c = norm(code).trim();
  if (c === "") return null;
  for (const item of items) {
    for (const v of item.variants) if (norm(v.barcode) === c || norm(v.sku) === c) return { item, variantId: v.id };
    if (norm(item.barcode) === c || norm(item.sku) === c) return { item, variantId: null };
  }
  return null;
}

/** Which rows of a long list to draw: the visible ones plus a few either side. */
export function windowRange(o: { scrollTop: number; viewport: number; rowHeight: number; count: number; overscan?: number }): { start: number; end: number } {
  const over = o.overscan ?? 6;
  const first = Math.floor(Math.max(0, o.scrollTop) / o.rowHeight);
  const visible = Math.ceil(Math.max(0, o.viewport) / o.rowHeight);
  return { start: Math.max(0, first - over), end: Math.min(o.count, first + visible + over) };
}

// ---- the selection sheet's guides -------------------------------------------------------------------------------

/** How many more choices a group still needs, for the "Choose 1" hints. 0 when it is satisfied. */
export function stillNeeded(group: PosOptionGroup, picked: QuoteSelection[]): number {
  const n = picked.filter((s) => s.groupId === group.id).reduce((t, s) => t + (s.qty ?? 1), 0);
  const min = Math.max(group.minSelect, group.required ? 1 : 0);
  return Math.max(0, min - n);
}

/** The short rule shown beside a group name: "Required · choose 1", "Choose up to 3", "Optional". */
export function groupRule(g: PosOptionGroup): string {
  if (g.mode === "single") return g.required ? "Required · choose 1" : "Optional · choose 1";
  const min = Math.max(g.minSelect, g.required ? 1 : 0);
  const max = g.maxSelect;
  const head = min > 0 ? "Required" : "Optional";
  if (max !== null && min > 0 && min === max) return `${head} · choose ${min}`;
  if (max !== null && min > 0) return `${head} · choose ${min} to ${max}`;
  if (max !== null) return `${head} · up to ${max}`;
  return min > 0 ? `${head} · at least ${min}` : head;
}

/** Whether another value can be added to a group (the group's maximum is not yet reached). */
export function canAddValue(group: PosOptionGroup, picked: QuoteSelection[]): boolean {
  if (group.maxSelect === null) return true;
  const n = picked.filter((s) => s.groupId === group.id).reduce((t, s) => t + (s.qty ?? 1), 0);
  return n < group.maxSelect;
}
