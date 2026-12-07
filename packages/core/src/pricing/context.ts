import type { Db } from "../db.js";
import { OptionService } from "../catalog/options.js";
import { VariantService } from "../catalog/variants.js";
import { rulesFor, unavailableReason } from "../catalog/availability.js";
import { quote, type QuoteBundleSlot, type Quote, type QuoteContext, type QuoteRequest } from "./quote.js";

interface ProductRow { id: string; name: string; kind: string; active: number; available: number; has_variants: number; price_minor: number; tax_rate_bp: number; is_bundle: number; sold_out_on: string | null }

/** Reads what `quote()` needs for one item from the database. Returns undefined when the item does not exist. */
/**
 * `opts.ignoreAvailability` is for paying an order that was already taken: the kitchen has made it, so a later
 * sold-out switch or the end of a schedule must not stop the payment.
 */
export function loadQuoteContext(db: Db, productId: string, at: Date = new Date(), opts: { ignoreAvailability?: boolean } = {}): QuoteContext | undefined {
  const p = db
    .prepare("SELECT id, name, kind, active, available, has_variants, price_minor, tax_rate_bp, is_bundle, sold_out_on FROM products WHERE id = ?")
    .get(productId) as ProductRow | undefined;
  if (!p) return undefined;
  const rules = rulesFor(db, productId);
  const soldOutVariant = new Map((db.prepare("SELECT id, sold_out_on FROM variants WHERE product_id = ?").all(productId) as { id: string; sold_out_on: string | null }[]).map((r) => [r.id, r.sold_out_on]));
  const variants = new VariantService(db).list(productId, true).map((v) => {
    const why = unavailableReason({ available: v.available, soldOutOn: soldOutVariant.get(v.id) ?? null, rules: rules.variant.get(v.id) ?? [] }, at);
    return { id: v.id, name: v.name, priceMinor: v.priceMinor, active: v.active, available: why === null, ...(why ? { unavailableReason: why } : {}) };
  });
  const itemWhy = unavailableReason({ available: p.available === 1, soldOutOn: p.sold_out_on, rules: rules.item }, at);
  const groups = new OptionService(db).effectiveGroups(productId, true).map((g) => ({
    id: g.id, name: g.name, mode: g.mode, required: g.required, minSelect: g.minSelect, maxSelect: g.maxSelect,
    values: g.values.map((v) => ({ id: v.id, name: v.name, priceDeltaMinor: v.priceDeltaMinor, active: v.active, available: v.available })),
  }));
  const bundle = p.is_bundle === 1 ? loadBundle(db, productId, at, opts.ignoreAvailability === true) : null;
  if (opts.ignoreAvailability) {
    for (const v of variants) { v.available = true; delete v.unavailableReason; }
  }
  return {
    item: { id: p.id, name: p.name, kind: p.kind === "ingredient" ? "ingredient" : "product", active: p.active === 1, available: itemWhy === null || opts.ignoreAvailability === true, ...(itemWhy && !opts.ignoreAvailability ? { unavailableReason: itemWhy } : {}), hasVariants: p.has_variants === 1, basePriceMinor: p.price_minor, taxRateBp: p.tax_rate_bp },
    variants,
    groups,
    bundle,
  };
}

function loadBundle(db: Db, productId: string, at: Date, ignoreAvailability: boolean): { slots: QuoteBundleSlot[] } {
  const rows = db
    .prepare(
      `SELECT s.id AS slot_id, s.name AS slot_name, s.qty, c.id AS choice_id, c.product_id, c.variant_id, c.upcharge_minor, c.is_default,
              p.name AS pname, p.active AS pactive, p.available AS pavail, p.sold_out_on AS psold, p.price_minor AS pprice, p.tax_rate_bp AS ptax,
              v.name AS vname, v.active AS vactive, v.available AS vavail, v.sold_out_on AS vsold, v.price_minor AS vprice
         FROM bundle_slots s JOIN bundle_choices c ON c.slot_id = s.id JOIN products p ON p.id = c.product_id LEFT JOIN variants v ON v.id = c.variant_id
        WHERE s.bundle_id = ? ORDER BY s.sort, s.rowid, c.sort, c.rowid`,
    )
    .all(productId) as { slot_id: string; slot_name: string; qty: number; choice_id: string; product_id: string; variant_id: string | null; upcharge_minor: number; is_default: number; pname: string; pactive: number; pavail: number; pprice: number; ptax: number; vname: string | null; vactive: number | null; vavail: number | null; vprice: number | null; psold: string | null; vsold: string | null }[];
  const compRules = new Map<string, ReturnType<typeof rulesFor>>();
  const componentOn = (r: (typeof rows)[number], when: Date): boolean => {
    if (ignoreAvailability) return true;
    let rl = compRules.get(r.product_id);
    if (!rl) compRules.set(r.product_id, (rl = rulesFor(db, r.product_id)));
    if (unavailableReason({ available: r.pavail === 1, soldOutOn: r.psold, rules: rl.item }, when) !== null) return false;
    return !r.variant_id || unavailableReason({ available: r.vavail === 1, soldOutOn: r.vsold, rules: rl.variant.get(r.variant_id) ?? [] }, when) === null;
  };
  const slots: QuoteBundleSlot[] = [];
  for (const r of rows) {
    let slot = slots.find((s) => s.id === r.slot_id);
    if (!slot) slots.push((slot = { id: r.slot_id, name: r.slot_name, qty: r.qty, choices: [] }));
    slot.choices.push({
      id: r.choice_id, productId: r.product_id, variantId: r.variant_id, name: r.pname, variantName: r.vname,
      listPriceMinor: r.variant_id ? r.vprice ?? 0 : r.pprice, upchargeMinor: r.upcharge_minor, isDefault: r.is_default === 1,
      usable: r.pactive === 1 && (!r.variant_id || r.vactive === 1) && componentOn(r, at), taxRateBp: r.ptax,
    });
  }
  return { slots };
}

/** Price a line from the live catalogue. */
export function quoteLine(db: Db, productId: string, req: QuoteRequest, at: Date = new Date()): Quote {
  const ctx = loadQuoteContext(db, productId, at);
  if (!ctx) throw Object.assign(new Error(`PRODUCT_NOT_FOUND: Product not found: ${productId}`), { code: "PRODUCT_NOT_FOUND" });
  return quote(ctx, req);
}
