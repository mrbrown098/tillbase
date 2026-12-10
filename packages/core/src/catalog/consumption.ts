import type { Db } from "../db.js";
import type { IngredientMode } from "./types.js";

/** What one chosen option does to stock, per unit sold, as it was when the sale was made. Kept on the sale line. */
export interface OptionStockNote {
  mode: IngredientMode;
  productId: string;
  name: string;
  /** Per unit sold and per time chosen. */
  qty: number;
  replacesProductId: string | null;
  replacesName: string | null;
  replacesQty: number;
}

/** A stock item and how much of it a sale line uses. */
export interface StockUse {
  productId: string;
  name: string;
  unit: string;
  qty: number;
  avgCost: number;
  track: boolean;
  /** Set when the stock is kept per version: the version of `productId` this use comes out of. */
  variantId?: string | null;
  variantName?: string | null;
}

interface LinkRow {
  id: string;
  ingredient_id: string;
  ingredient_qty: number;
  ingredient_mode: IngredientMode;
  replaces_id: string | null;
  replaces_qty: number;
}
interface StockRow { id: string; name: string; unit: string; avg_cost: number; track_stock: number }

/**
 * The stock a line uses once its chosen options are counted: what the item itself (or its recipe) uses, plus what
 * "add" choices use, minus what "remove" and "replace" choices take out (never below zero). A choice without a link
 * changes nothing. Used by checkout, so the stock movements, the cost of goods and a refund all come from this one
 * list.
 */
export function useWithOptions(
  db: Db,
  base: StockUse[],
  chosen: { valueId: string; qty: number }[],
  lineQty: number,
): { uses: StockUse[]; notes: Map<string, OptionStockNote> } {
  const notes = new Map<string, OptionStockNote>();
  if (chosen.length === 0) return { uses: base, notes };
  const links = new Map<string, LinkRow>();
  const get = db.prepare("SELECT id, ingredient_id, ingredient_qty, ingredient_mode, replaces_id, replaces_qty FROM option_values WHERE id = ? AND ingredient_id IS NOT NULL");
  for (const c of chosen) {
    const r = get.get(c.valueId) as LinkRow | undefined;
    if (r) links.set(c.valueId, r);
  }
  if (links.size === 0) return { uses: base, notes };

  const stock = db.prepare("SELECT id, name, unit, avg_cost, track_stock FROM products WHERE id = ?");
  const rowOf = (id: string): StockRow => {
    const r = stock.get(id) as StockRow | undefined;
    if (!r) throw new Error("An ingredient used by a choice no longer exists");
    return r;
  };
  const delta = new Map<string, number>();
  const bump = (id: string, by: number) => delta.set(id, (delta.get(id) ?? 0) + by);
  for (const c of chosen) {
    const l = links.get(c.valueId);
    if (!l) continue;
    const times = c.qty * lineQty;
    const ing = rowOf(l.ingredient_id);
    const rep = l.replaces_id ? rowOf(l.replaces_id) : null;
    if (l.ingredient_mode === "remove") bump(l.ingredient_id, -l.ingredient_qty * times);
    else {
      bump(l.ingredient_id, l.ingredient_qty * times);
      if (l.ingredient_mode === "replace" && l.replaces_id) bump(l.replaces_id, -l.replaces_qty * times);
    }
    notes.set(c.valueId, {
      mode: l.ingredient_mode, productId: l.ingredient_id, name: ing.name, qty: l.ingredient_qty,
      replacesProductId: l.ingredient_mode === "replace" ? l.replaces_id : null, replacesName: l.ingredient_mode === "replace" ? rep?.name ?? null : null,
      replacesQty: l.ingredient_mode === "replace" ? l.replaces_qty : 0,
    });
  }

  const byId = new Map(base.map((u) => [u.productId, { ...u }]));
  for (const [id, d] of delta) {
    const cur = byId.get(id);
    if (cur) cur.qty = Math.max(0, Math.round((cur.qty + d) * 1e9) / 1e9);
    else if (d > 1e-12) {
      const r = rowOf(id);
      byId.set(id, { productId: id, name: r.name, unit: r.unit, qty: Math.round(d * 1e9) / 1e9, avgCost: r.avg_cost, track: r.track_stock === 1 });
    }
  }
  return { uses: [...byId.values()].filter((u) => u.qty > 1e-12), notes };
}
