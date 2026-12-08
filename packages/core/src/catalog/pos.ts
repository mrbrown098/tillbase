import type { Db } from "../db.js";
import { tidy } from "../inventory.js";
import { AvailabilityService, unavailableReason } from "./availability.js";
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
  /** Why it cannot be sold now, or null. */
  unavailableReason: string | null;
  /** This version's own stock when the item keeps stock per version, otherwise null or absent (the item's stock is shared). Always set by the backend; optional so older fixtures still type-check. */
  stock?: number | null;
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
  /** False when sold out, sold out today, or outside its schedule. The till may still show the item, greyed out. */
  available: boolean;
  /** Why it cannot be sold now, in words ("is sold out for today"), or null. */
  unavailableReason: string | null;
  trackStock: boolean;
  /** On hand now; meaningful when `trackStock`. */
  stock: number;
  hasVariants: boolean;
  /** Active variants in display order. Empty for an item without variants. */
  variants: PosVariant[];
  /** The groups that apply (the item's own, then its category's), archived groups and values left out. */
  optionGroups: PosOptionGroup[];
  /** True when each version has its own stock (see `variants[].stock`). */
  variantStock?: boolean;
  /** For a bundle (deal): its slots and choices. Null for an ordinary item. Pick with `components` in quoteItem/checkout. */
  bundle: PosBundle | null;
}
export interface PosBundleChoice { id: string; productId: string; variantId: string | null; name: string; upchargeMinor: number; isDefault: boolean; available: boolean }
export interface PosBundleSlot { id: string; name: string; qty: number; choices: PosBundleChoice[] }
export interface PosBundle { slots: PosBundleSlot[] }
export interface PosCategory { id: string; name: string; parentId: string | null; sort: number }
export interface PosCatalog { generatedAt: string; categories: PosCategory[]; items: PosItem[] }

const b = (n: number) => n === 1;

/** Reads the whole sellable catalogue with a fixed number of queries, however many items there are. */
export function loadPosCatalog(db: Db, at: Date = new Date()): PosCatalog {
  const rules = new AvailabilityService(db).allRules();
  const cats = db.prepare("SELECT id, name, parent_id, sort FROM categories WHERE active = 1 ORDER BY sort, lower(name), rowid").all() as { id: string; name: string; parent_id: string | null; sort: number }[];
  const parentOf = new Map((db.prepare("SELECT id, parent_id FROM categories").all() as { id: string; parent_id: string | null }[]).map((c) => [c.id, c.parent_id]));
  const vstock = new Map((db.prepare("SELECT m.variant_id AS id, SUM(m.qty_delta) AS q FROM stock_movements m JOIN products p ON p.id = m.product_id AND p.variant_stock = 1 WHERE m.variant_id IS NOT NULL GROUP BY m.variant_id").all() as { id: string; q: number }[]).map((r) => [r.id, tidy(r.q)]));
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
  for (const v of db.prepare("SELECT id, product_id, name, sku, barcode, price_minor, available, sold_out_on FROM variants WHERE active = 1 ORDER BY product_id, sort, lower(name), rowid").all() as { id: string; product_id: string; name: string; sku: string | null; barcode: string | null; price_minor: number; available: number; sold_out_on: string | null }[]) {
    const list = variants.get(v.product_id) ?? [];
    const why = unavailableReason({ available: b(v.available), soldOutOn: v.sold_out_on, rules: rules.variant.get(v.id) ?? [] }, at);
    list.push({ id: v.id, name: v.name, sku: v.sku, barcode: v.barcode, priceMinor: v.price_minor, available: why === null, unavailableReason: why, stock: vstock.get(v.id) ?? null });
    variants.set(v.product_id, list);
  }

  // Bundles: one query for every slot and choice. A choice is available when its component can be sold now.
  const bundleSlots = new Map<string, PosBundleSlot[]>();
  const slotById = new Map<string, PosBundleSlot>();
  for (const sl of db.prepare("SELECT id, bundle_id, name, qty FROM bundle_slots ORDER BY bundle_id, sort, rowid").all() as { id: string; bundle_id: string; name: string; qty: number }[]) {
    const slot: PosBundleSlot = { id: sl.id, name: sl.name, qty: sl.qty, choices: [] };
    slotById.set(sl.id, slot);
    bundleSlots.set(sl.bundle_id, [...(bundleSlots.get(sl.bundle_id) ?? []), slot]);
  }
  for (const c of db
    .prepare(
      `SELECT c.id, c.slot_id, c.product_id, c.variant_id, c.upcharge_minor, c.is_default, p.name AS pname, p.active AS pactive, p.available AS pavail, p.sold_out_on AS psold, v.name AS vname, v.active AS vactive, v.available AS vavail, v.sold_out_on AS vsold
         FROM bundle_choices c JOIN products p ON p.id = c.product_id LEFT JOIN variants v ON v.id = c.variant_id ORDER BY c.slot_id, c.sort, c.rowid`,
    )
    .all() as { id: string; slot_id: string; product_id: string; variant_id: string | null; upcharge_minor: number; is_default: number; pname: string; pactive: number; pavail: number; vname: string | null; vactive: number | null; vavail: number | null; psold: string | null; vsold: string | null }[]) {
    slotById.get(c.slot_id)?.choices.push({
      id: c.id, productId: c.product_id, variantId: c.variant_id, name: c.vname ? `${c.pname} (${c.vname})` : c.pname,
      upchargeMinor: c.upcharge_minor, isDefault: c.is_default === 1,
      available: c.pactive === 1 && (c.variant_id === null || c.vactive === 1)
        && unavailableReason({ available: c.pavail === 1, soldOutOn: c.psold, rules: rules.item.get(c.product_id) ?? [] }, at) === null
        && (c.variant_id === null || unavailableReason({ available: c.vavail === 1, soldOutOn: c.vsold, rules: rules.variant.get(c.variant_id) ?? [] }, at) === null),
    });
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
    .prepare("SELECT id, name, category_id, sell_type, unit, sku, barcode, price_minor, tax_rate_bp, available, sold_out_on, track_stock, has_variants, variant_stock FROM products WHERE kind = 'product' AND active = 1 ORDER BY lower(name), rowid")
    .all() as { id: string; name: string; category_id: string | null; sell_type: SellType; unit: string; sku: string | null; barcode: string | null; price_minor: number; tax_rate_bp: number; available: number; sold_out_on: string | null; track_stock: number; has_variants: number; variant_stock: number }[];
  const items: PosItem[] = rows.map((p) => {
    const seen = new Set<string>();
    const optionGroups: PosOptionGroup[] = [];
    for (const id of [...(direct.get(p.id) ?? []), ...(p.category_id ? categoryGroups(p.category_id) : [])]) {
      if (seen.has(id)) continue;
      seen.add(id);
      const g = groups.get(id);
      if (g) optionGroups.push(g);
    }
    const why = unavailableReason({ available: b(p.available), soldOutOn: p.sold_out_on, rules: rules.item.get(p.id) ?? [] }, at);
    return {
      id: p.id, name: p.name, categoryId: p.category_id, sellType: p.sell_type, unit: p.unit, sku: p.sku, barcode: p.barcode,
      priceMinor: p.price_minor, taxRateBp: p.tax_rate_bp, available: why === null, unavailableReason: why, trackStock: b(p.track_stock), stock: stock.get(p.id) ?? 0,
      hasVariants: b(p.has_variants), variantStock: b(p.variant_stock), variants: variants.get(p.id) ?? [], optionGroups,
      bundle: bundleSlots.has(p.id) ? { slots: bundleSlots.get(p.id)! } : null,
    };
  });
  return { generatedAt: new Date().toISOString(), categories: cats.map((c) => ({ id: c.id, name: c.name, parentId: c.parent_id, sort: c.sort })), items };
}
