import { taxFor } from "../money.js";

/**
 * The one place a line's price is worked out: base or variant price, options, discount, tax, rounding.
 * This file is pure. It reads no database, uses no clock and no random numbers, so the same input always gives
 * the same answer, and the till, the checkout and a future server all share it.
 */

export const QUOTE_ERROR_CODES = [
  "PRODUCT_NOT_FOUND", "PRODUCT_INACTIVE", "NOT_SELLABLE", "INVALID_QTY",
  "VARIANT_REQUIRED", "VARIANT_NOT_ALLOWED", "VARIANT_NOT_FOUND", "VARIANT_INACTIVE", "VARIANT_UNAVAILABLE",
  "OPTION_GROUP_NOT_ALLOWED", "OPTION_NOT_FOUND", "OPTION_INACTIVE", "OPTION_UNAVAILABLE", "OPTION_REQUIRED", "OPTION_MIN", "OPTION_MAX",
  "OPTION_DUPLICATE", "OPTION_QTY", "INVALID_DISCOUNT", "DISCOUNT_TOO_LARGE", "NEGATIVE_PRICE", "PRICE_MISMATCH", "PRICE_OVERRIDE_NOT_ALLOWED",
  "BUNDLE_SLOT_REQUIRED", "BUNDLE_SLOT_NOT_FOUND", "BUNDLE_SLOT_DUPLICATE", "BUNDLE_CHOICE_NOT_FOUND", "BUNDLE_CHOICE_UNAVAILABLE", "BUNDLE_MIXED_TAX",
  "ITEM_NOT_AVAILABLE", "VARIANT_NOT_AVAILABLE",
] as const;
export type QuoteErrorCode = (typeof QUOTE_ERROR_CODES)[number];

export interface QuoteIssue {
  code: QuoteErrorCode;
  message: string;
  groupId?: string;
  valueId?: string;
  slotId?: string;
  choiceId?: string;
}

/** Thrown for the first problem found. The message starts with the code ("OPTION_MAX: ..."). */
export class QuoteError extends Error {
  readonly code: QuoteErrorCode;
  readonly issues: QuoteIssue[];
  constructor(issues: QuoteIssue[]) {
    const first = issues[0]!;
    super(`${first.code}: ${first.message}`);
    this.name = "QuoteError";
    this.code = first.code;
    this.issues = issues;
  }
}

// ---- What the quote needs to know (the caller loads it) ---------------------------------------------------------

export interface QuoteItem {
  id: string;
  name: string;
  /** Only "product" can be sold. */
  kind: "product" | "ingredient";
  active: boolean;
  available: boolean;
  hasVariants: boolean;
  basePriceMinor: number;
  taxRateBp: number;
  /** Why it cannot be sold now ("is sold out for today"), when `available` is false. */
  unavailableReason?: string;
}

export interface QuoteVariant {
  id: string;
  name: string;
  priceMinor: number;
  active: boolean;
  available: boolean;
  unavailableReason?: string;
}

export interface QuoteOptionValue {
  id: string;
  name: string;
  priceDeltaMinor: number;
  active: boolean;
  available: boolean;
}

export interface QuoteOptionGroup {
  id: string;
  name: string;
  mode: "single" | "multiple";
  required: boolean;
  minSelect: number;
  maxSelect: number | null;
  values: QuoteOptionValue[];
}

/** One thing that can fill a bundle slot. `usable` is false when the component is archived or not available. */
export interface QuoteBundleChoice {
  id: string;
  productId: string;
  variantId: string | null;
  name: string;
  variantName: string | null;
  /** What the component would sell for on its own. Used only to share the bundle's tax and net over its parts. */
  listPriceMinor: number;
  upchargeMinor: number;
  isDefault: boolean;
  usable: boolean;
  taxRateBp: number;
}
export interface QuoteBundleSlot { id: string; name: string; qty: number; choices: QuoteBundleChoice[] }

/** The catalogue facts for one item: the item, its variants, and the option groups that apply to it. */
export interface QuoteContext {
  item: QuoteItem;
  variants: QuoteVariant[];
  groups: QuoteOptionGroup[];
  /** Present when the item is a bundle (deal). */
  bundle?: { slots: QuoteBundleSlot[] } | null;
}

export interface QuoteRequest {
  variantId: string | null;
  qty: number;
  selections: { groupId: string; valueId: string; qty?: number }[];
  /** For a bundle: the choice picked for each slot. A slot left out gets its default choice. */
  components?: { slotId: string; choiceId: string }[];
  discount?: { kind: "amount"; amountMinor: number } | { kind: "percent"; basisPoints: number } | null;
}

export interface QuoteBreakdownLine {
  kind: "base" | "variant" | "option" | "upcharge" | "discount" | "tax";
  label: string;
  amountMinor: number;
}

/** What fills one slot of a bundle line, for one bundle. */
export interface QuoteComponent {
  slotId: string;
  slotName: string;
  choiceId: string;
  productId: string;
  variantId: string | null;
  name: string;
  variantName: string | null;
  /** How many of it one bundle contains. */
  qtyPerUnit: number;
  upchargeMinor: number;
  listPriceMinor: number;
}

export interface Quote {
  productId: string;
  variantId: string | null;
  qty: number;
  unitBaseMinor: number;
  optionsPerUnitMinor: number;
  unitPriceMinor: number;
  grossMinor: number;
  discountMinor: number;
  netMinor: number;
  taxRateBp: number;
  taxMinor: number;
  totalMinor: number;
  breakdown: QuoteBreakdownLine[];
  /** The parts of a bundle line (empty for any other item). */
  components: QuoteComponent[];
}

/** Which choice fills each slot of a bundle: the one asked for, or the slot's default. */
function resolveBundle(ctx: QuoteContext, req: QuoteRequest, add: (i: QuoteIssue) => void): QuoteComponent[] {
  const out: QuoteComponent[] = [];
  const bundle = ctx.bundle;
  const asked = req.components ?? [];
  if (!bundle) {
    if (asked.length > 0) add({ code: "BUNDLE_SLOT_NOT_FOUND", message: `${ctx.item.name} is not a deal, so there is nothing to choose` });
    return out;
  }
  const bySlot = new Map<string, string>();
  for (const a of asked) {
    const slot = bundle.slots.find((s) => s.id === a.slotId);
    if (!slot) { add({ code: "BUNDLE_SLOT_NOT_FOUND", message: `${ctx.item.name} has no such part to choose`, slotId: a.slotId }); continue; }
    if (bySlot.has(slot.id)) { add({ code: "BUNDLE_SLOT_DUPLICATE", message: `"${slot.name}" was chosen twice`, slotId: slot.id }); continue; }
    bySlot.set(slot.id, a.choiceId);
  }
  for (const slot of bundle.slots) {
    const wanted = bySlot.get(slot.id);
    const choice = wanted !== undefined ? slot.choices.find((c) => c.id === wanted) : slot.choices.find((c) => c.isDefault);
    if (wanted === undefined && !choice) { add({ code: "BUNDLE_SLOT_REQUIRED", message: `Choose "${slot.name}"`, slotId: slot.id }); continue; }
    if (!choice) { add({ code: "BUNDLE_CHOICE_NOT_FOUND", message: `That is not one of the choices for "${slot.name}"`, slotId: slot.id, ...(wanted ? { choiceId: wanted } : {}) }); continue; }
    const label = choice.variantName ? `${choice.name} (${choice.variantName})` : choice.name;
    if (!choice.usable) { add({ code: "BUNDLE_CHOICE_UNAVAILABLE", message: `${label} is not available right now`, slotId: slot.id, choiceId: choice.id }); continue; }
    if (choice.taxRateBp !== ctx.item.taxRateBp) {
      add({ code: "BUNDLE_MIXED_TAX", message: `${label} is taxed at ${choice.taxRateBp / 100}% but ${ctx.item.name} at ${ctx.item.taxRateBp / 100}%. A deal has one tax rate`, slotId: slot.id, choiceId: choice.id });
      continue;
    }
    out.push({ slotId: slot.id, slotName: slot.name, choiceId: choice.id, productId: choice.productId, variantId: choice.variantId, name: choice.name, variantName: choice.variantName, qtyPerUnit: slot.qty, upchargeMinor: choice.upchargeMinor, listPriceMinor: choice.listPriceMinor });
  }
  return out;
}

const isWhole = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n);

/** Every problem with the request, not just the first. Empty when the request can be priced. */
export function quoteIssues(ctx: QuoteContext, req: QuoteRequest): QuoteIssue[] {
  const issues: QuoteIssue[] = [];
  const add = (code: QuoteErrorCode, message: string, groupId?: string, valueId?: string) =>
    issues.push({ code, message, ...(groupId ? { groupId } : {}), ...(valueId ? { valueId } : {}) });
  const { item } = ctx;

  if (item.kind !== "product") add("NOT_SELLABLE", `${item.name} is an ingredient and cannot be sold`);
  else if (!item.active) add("PRODUCT_INACTIVE", `${item.name} is archived`);
  else if (!item.available) add("ITEM_NOT_AVAILABLE", `${item.name} ${item.unavailableReason ?? "is not available right now"}`);

  if (typeof req.qty !== "number" || !Number.isFinite(req.qty) || !(req.qty > 0)) add("INVALID_QTY", "Quantity must be greater than zero");

  // Base or variant.
  if (item.hasVariants) {
    if (req.variantId === null || req.variantId === undefined) add("VARIANT_REQUIRED", `Choose which version of ${item.name}`);
    else {
      const v = ctx.variants.find((x) => x.id === req.variantId);
      if (!v) add("VARIANT_NOT_FOUND", `That version does not belong to ${item.name}`);
      else if (!v.active) add("VARIANT_INACTIVE", `${item.name} (${v.name}) is archived`);
      else if (!v.available) add("VARIANT_NOT_AVAILABLE", `${item.name} (${v.name}) ${v.unavailableReason ?? "is not available right now"}`);
    }
  } else if (req.variantId !== null && req.variantId !== undefined) {
    add("VARIANT_NOT_ALLOWED", `${item.name} has no versions to choose from`);
  }

  // Options.
  const totals = new Map<string, number>();
  const seen = new Set<string>();
  for (const s of req.selections ?? []) {
    const group = ctx.groups.find((g) => g.id === s.groupId);
    if (!group) {
      add("OPTION_GROUP_NOT_ALLOWED", `${item.name} does not ask that question`, s.groupId, s.valueId);
      continue;
    }
    const value = group.values.find((v) => v.id === s.valueId);
    if (!value) {
      add("OPTION_NOT_FOUND", `That choice is not part of "${group.name}"`, group.id, s.valueId);
      continue;
    }
    const qty = s.qty === undefined ? 1 : s.qty;
    if (!isWhole(qty) || qty < 1 || (group.mode === "single" && qty !== 1)) {
      add("OPTION_QTY", `"${group.name}: ${value.name}" must be chosen once${group.mode === "multiple" ? " or more, in whole numbers" : ""}`, group.id, value.id);
      continue;
    }
    const key = `${group.id}\u0000${value.id}`;
    if (seen.has(key)) {
      add("OPTION_DUPLICATE", `"${group.name}: ${value.name}" was chosen twice. Use a quantity instead`, group.id, value.id);
      continue;
    }
    seen.add(key);
    if (!value.active) add("OPTION_INACTIVE", `"${group.name}: ${value.name}" is archived`, group.id, value.id);
    else if (!value.available) add("OPTION_UNAVAILABLE", `"${group.name}: ${value.name}" is not available right now`, group.id, value.id);
    totals.set(group.id, (totals.get(group.id) ?? 0) + qty);
  }
  for (const g of ctx.groups) {
    const n = totals.get(g.id) ?? 0;
    const need = Math.max(g.minSelect, g.required ? 1 : 0);
    if (n < need) {
      add(n === 0 ? "OPTION_REQUIRED" : "OPTION_MIN", n === 0 ? `Choose from "${g.name}"` : `"${g.name}" needs at least ${need} choice${need === 1 ? "" : "s"}`, g.id);
    }
    if (g.maxSelect !== null && n > g.maxSelect) add("OPTION_MAX", `"${g.name}" allows at most ${g.maxSelect} choice${g.maxSelect === 1 ? "" : "s"}`, g.id);
  }

  // Bundle parts.
  resolveBundle(ctx, req, (i) => issues.push(i));

  // Discount shape (its size is checked against the line once the price is known).
  const d = req.discount;
  if (d) {
    if (d.kind === "amount" && !(isWhole(d.amountMinor) && d.amountMinor >= 0)) add("INVALID_DISCOUNT", "A discount must be a whole amount of 0 or more");
    else if (d.kind === "percent" && !(isWhole(d.basisPoints) && d.basisPoints >= 0 && d.basisPoints <= 10_000)) add("INVALID_DISCOUNT", "A percentage discount must be between 0% and 100%");
    else if (d.kind !== "amount" && d.kind !== "percent") add("INVALID_DISCOUNT", "Unknown kind of discount");
  }
  return issues;
}

/** Price one line. Throws `QuoteError` (code first in the message) for the first problem. */
export function quote(ctx: QuoteContext, req: QuoteRequest): Quote {
  const issues = quoteIssues(ctx, req);
  if (issues.length > 0) throw new QuoteError(issues);
  const { item } = ctx;

  const variant = item.hasVariants ? ctx.variants.find((v) => v.id === req.variantId)! : null;
  const unitBase = variant ? variant.priceMinor : item.basePriceMinor;
  const breakdown: QuoteBreakdownLine[] = [
    variant ? { kind: "variant", label: `${item.name} (${variant.name})`, amountMinor: unitBase } : { kind: "base", label: item.name, amountMinor: unitBase },
  ];

  let optionsPerUnit = 0;
  for (const g of ctx.groups) {
    for (const s of req.selections) {
      if (s.groupId !== g.id) continue;
      const v = g.values.find((x) => x.id === s.valueId)!;
      const qty = s.qty ?? 1;
      const amount = v.priceDeltaMinor * qty;
      optionsPerUnit += amount;
      breakdown.push({ kind: "option", label: qty === 1 ? `${g.name}: ${v.name}` : `${g.name}: ${v.name} x ${qty}`, amountMinor: amount });
    }
  }
  // A deal's parts are never charged on their own; only the picked choices' upcharges are added.
  const components = resolveBundle(ctx, req, () => undefined);
  for (const c of components) {
    if (c.upchargeMinor === 0) continue;
    optionsPerUnit += c.upchargeMinor;
    breakdown.push({ kind: "upcharge", label: `${c.slotName}: ${c.variantName ? `${c.name} (${c.variantName})` : c.name}`, amountMinor: c.upchargeMinor });
  }
  const unitPrice = unitBase + optionsPerUnit;
  if (unitPrice < 0) throw new QuoteError([{ code: "NEGATIVE_PRICE", message: `The choices make the price of ${item.name} less than zero` }]);

  const gross = Math.round(req.qty * unitPrice);
  let discount = 0;
  const d = req.discount;
  if (d) discount = d.kind === "amount" ? d.amountMinor : Math.floor((gross * d.basisPoints + 5_000) / 10_000);
  if (discount > gross) throw new QuoteError([{ code: "DISCOUNT_TOO_LARGE", message: `The discount is larger than the line total for ${item.name}` }]);
  const net = gross - discount;
  const tax = taxFor(net, item.taxRateBp);
  if (discount > 0) breakdown.push({ kind: "discount", label: "Discount", amountMinor: -discount });
  if (tax > 0) breakdown.push({ kind: "tax", label: "Tax", amountMinor: tax });

  return {
    productId: item.id,
    variantId: variant ? variant.id : null,
    qty: req.qty,
    unitBaseMinor: unitBase,
    optionsPerUnitMinor: optionsPerUnit,
    unitPriceMinor: unitPrice,
    grossMinor: gross,
    discountMinor: discount,
    netMinor: net,
    taxRateBp: item.taxRateBp,
    taxMinor: tax,
    totalMinor: net + tax,
    breakdown,
    components,
  };
}
