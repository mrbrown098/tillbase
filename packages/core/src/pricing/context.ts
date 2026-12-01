import type { Db } from "../db.js";
import { OptionService } from "../catalog/options.js";
import { VariantService } from "../catalog/variants.js";
import { quote, type Quote, type QuoteContext, type QuoteRequest } from "./quote.js";

interface ProductRow { id: string; name: string; kind: string; active: number; available: number; has_variants: number; price_minor: number; tax_rate_bp: number }

/** Reads what `quote()` needs for one item from the database. Returns undefined when the item does not exist. */
export function loadQuoteContext(db: Db, productId: string): QuoteContext | undefined {
  const p = db
    .prepare("SELECT id, name, kind, active, available, has_variants, price_minor, tax_rate_bp FROM products WHERE id = ?")
    .get(productId) as ProductRow | undefined;
  if (!p) return undefined;
  const variants = new VariantService(db).list(productId, true).map((v) => ({ id: v.id, name: v.name, priceMinor: v.priceMinor, active: v.active, available: v.available }));
  const groups = new OptionService(db).effectiveGroups(productId, true).map((g) => ({
    id: g.id, name: g.name, mode: g.mode, required: g.required, minSelect: g.minSelect, maxSelect: g.maxSelect,
    values: g.values.map((v) => ({ id: v.id, name: v.name, priceDeltaMinor: v.priceDeltaMinor, active: v.active, available: v.available })),
  }));
  return {
    item: { id: p.id, name: p.name, kind: p.kind === "ingredient" ? "ingredient" : "product", active: p.active === 1, available: p.available === 1, hasVariants: p.has_variants === 1, basePriceMinor: p.price_minor, taxRateBp: p.tax_rate_bp },
    variants,
    groups,
  };
}

/** Price a line from the live catalogue. */
export function quoteLine(db: Db, productId: string, req: QuoteRequest): Quote {
  const ctx = loadQuoteContext(db, productId);
  if (!ctx) throw Object.assign(new Error(`PRODUCT_NOT_FOUND: Product not found: ${productId}`), { code: "PRODUCT_NOT_FOUND" });
  return quote(ctx, req);
}
