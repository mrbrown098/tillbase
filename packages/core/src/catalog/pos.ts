import type { Db } from "../db.js";
import { tidy } from "../inventory.js";
import type { SellType } from "./types.js";

/**
 * Everything the till needs to show and to ask a price for, in one read. The till only displays these numbers:
 * a price it will charge always comes from `quote` (see pricing/quote.ts), never from adding these up.
 */
export interface PosOptionValue { id: string; name: string; priceDeltaMinor: number; available: boolean }
export interface PosOptionGroup {
  id: string;
  name: string;
  mode: "single" | "multiple";
  required: boolean;
  minSelect: number;
  maxSelect: number | null;
  values: PosOptionValue[];
}
export interface PosVariant {
  id: string;
  name: string;
  sku: string | null;
  barcode: string | null;
  priceMinor: number;
  available: boolean;
}
export interface PosItem {
  id: string;
  name: string;
  categoryId: string | null;
  sellType: SellType;
  unit: string;
  sku: string | null;
  barcode: string | null;
  /** The item's own price. For an item with variants, ask for a quote with a variant instead. */
  priceMinor: number;
  taxRateBp: number;
  /** False when marked sold out. The till may still show the item, greyed out. */
  available: boolean;
  trackStock: boolean;
  /** On hand now; meaningful when `trackStock`. */
  stock: number;
  hasVariants: boolean;
  /** Active variants in display order. Empty for an item without variants. */
  variants: PosVariant[];
  /** The groups that apply (the item's own, then its category's), archived groups and values left out. */
  optionGroups: PosOptionGroup[];
}
export interface PosCategory { id: string; name: string; parentId: string | null; sort: number }
export interface PosCatalog { generatedAt: string; categories: PosCategory[]; items: PosItem[] }

const b = (n: number) => n === 1;

/** Reads the whole sellable catalogue with a fixed number of queries, however many items there are. */
export function loadPosCatalog(db: Db): PosCatalog {
  const cats = db.prepare("SELECT id, name, parent_id, sort FROM categories WHERE active = 1 ORDER BY sort, lower(name), rowid").all() as { id: string; name: string; parent_id: string | null; sort: number }[];
  const parentOf = new Map((db.prepare("SELECT id, parent_id FROM categories").all() as { id: string; parent_id: string | null }[]).map((c) => [c.id, c.parent_id]));
  const stock = new Map((db.prepare("SELECT product_id AS id, SUM(qty_delta) AS q FROM stock_movements GROUP BY product_id").all() as { id: string; q: number }[]).map((r) => [r.id, tidy(r.q)]));

  const groups = new Map<string, PosOptionGroup>();
  for (const g of db.prepare("SELECT id, name, mode, required, min_select, max_select FROM option_groups WHERE active = 1").all() as { id: string; name: string; mode: "single" | "multiple"; required: number; min_select: number; max_select: number | null }[]) {
    groups.set(g.id, { id: g.id, name: g.name, mode: g.mode, required: b(g.required), minSelect: g.min_select, maxSelect: g.max_select, values: [] });
  }
  for (const v of db.prepare("SELECT id, group_id, name, price_delta_minor, available FROM option_values WHERE active = 1 ORDER BY sort, lower(name), rowid").all() as { id: string; group_id: string; name: string; price_delta_minor: number; available: number }[]) {
    groups.get(v.group_id)?.values.push({ id: v.id, name: v.name, priceDeltaMinor: v.price_delta_minor, available: b(v.available) });
  }
  const direct = new Map<string, string[]>();
  for (const r of db.prepare("SELECT product_id, group_id FROM item_option_groups ORDER BY sort, rowid").all() as { product_id: string; group_id: string }[]) {
    direct.set(r.product_id, [...(direct.get(r.product_id) ?? []), r.group_id]);
  }
  const byCategory = new Map<string, string[]>();
  for (const r of db.prepare("SELECT category_id, group_id FROM category_option_groups ORDER BY sort, rowid").all() as { category_id: string; group_id: string }[]) {
    byCategory.set(r.category_id, [...(byCategory.get(r.category_id) ?? []), r.group_id]);
  }
  const variants = new Map<string, PosVariant[]>();
  for (const v of db.prepare("SELECT id, product_id, name, sku, barcode, price_minor, available FROM variants WHERE active = 1 ORDER BY product_id, sort, lower(name), rowid").all() as { id: string; product_id: string; name: string; sku: string | null; barcode: string | null; price_minor: number; available: number }[]) {
    const list = variants.get(v.product_id) ?? [];
    list.push({ id: v.id, name: v.name, sku: v.sku, barcode: v.barcode, priceMinor: v.price_minor, available: b(v.available) });
    variants.set(v.product_id, list);
  }

  const chainCache = new Map<string, string[]>();
  const categoryGroups = (categoryId: string): string[] => {
    const hit = chainCache.get(categoryId);
    if (hit) return hit;
    const out: string[] = [];
    for (let c: string | null | undefined = categoryId, n = 0; c && n < 8; c = parentOf.get(c), n++) out.push(...(byCategory.get(c) ?? []));
    chainCache.set(categoryId, out);
    return out;
  };

  const rows = db
    .prepare("SELECT id, name, category_id, sell_type, unit, sku, barcode, price_minor, tax_rate_bp, available, track_stock, has_variants FROM products WHERE kind = 'product' AND active = 1 ORDER BY lower(name), rowid")
    .all() as { id: string; name: string; category_id: string | null; sell_type: SellType; unit: string; sku: string | null; barcode: string | null; price_minor: number; tax_rate_bp: number; available: number; track_stock: number; has_variants: number }[];
  const items: PosItem[] = rows.map((p) => {
    const seen = new Set<string>();
    const optionGroups: PosOptionGroup[] = [];
    for (const id of [...(direct.get(p.id) ?? []), ...(p.category_id ? categoryGroups(p.category_id) : [])]) {
      if (seen.has(id)) continue;
      seen.add(id);
      const g = groups.get(id);
      if (g) optionGroups.push(g);
    }
    return {
      id: p.id, name: p.name, categoryId: p.category_id, sellType: p.sell_type, unit: p.unit, sku: p.sku, barcode: p.barcode,
      priceMinor: p.price_minor, taxRateBp: p.tax_rate_bp, available: b(p.available), trackStock: b(p.track_stock), stock: stock.get(p.id) ?? 0,
      hasVariants: b(p.has_variants), variants: variants.get(p.id) ?? [], optionGroups,
    };
  });
  return { generatedAt: new Date().toISOString(), categories: cats.map((c) => ({ id: c.id, name: c.name, parentId: c.parent_id, sort: c.sort })), items };
}
