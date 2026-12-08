import { randomUUID } from "node:crypto";
import type { Db } from "../db.js";
import { nowIso } from "./util.js";

/**
 * Stock kept per version (size, flavour) of an item, switched on item by item.
 *
 * - Off (the default, and how every item behaved before): all versions of an item share one stock.
 * - On: every stock movement of the item names its version, a sale of a version needs that version's stock,
 *   and the item's own stock is the sum of its versions. Average cost stays per item.
 * - Only for an item that is sold as itself (no recipe): an item made from a recipe uses up its ingredients,
 *   and those have no versions. A deal takes stock from each chosen part, in that part's version if it names one.
 * - Turning it on moves some of the stock the item already has to its versions (the rest stays "unassigned" and
 *   cannot be sold until it is moved); the item's total does not change. Turning it off puts everything back.
 */
export interface VariantStockView {
  on: boolean;
  total: number;
  /** Stock of an item that is on but not yet given to a version. */
  unassigned: number;
  variants: { id: string; name: string; stock: number }[];
}

const tidy = (n: number): number => Math.round(n * 1e6) / 1e6;

export class VariantStockService {
  constructor(private readonly db: Db) {}

  private product(productId: string): { id: string; name: string; track: number; on: number; hasVariants: number } {
    const p = this.db.prepare("SELECT id, name, track_stock AS track, variant_stock AS on, has_variants AS hasVariants FROM products WHERE id = ? AND kind = 'product' AND is_system = 0").get(productId) as
      { id: string; name: string; track: number; on: number; hasVariants: number } | undefined;
    if (!p) throw new Error("Item not found");
    return p;
  }

  get(productId: string): VariantStockView {
    const p = this.product(productId);
    const rows = this.db.prepare("SELECT variant_id AS v, SUM(qty_delta) AS q FROM stock_movements WHERE product_id = ? GROUP BY variant_id").all(productId) as { v: string | null; q: number }[];
    const by = new Map(rows.map((r) => [r.v, tidy(r.q)]));
    const variants = (this.db.prepare("SELECT id, name FROM variants WHERE product_id = ? ORDER BY sort, rowid").all(productId) as { id: string; name: string }[]).map((v) => ({ ...v, stock: by.get(v.id) ?? 0 }));
    return { on: p.on === 1, total: tidy(rows.reduce((a, r) => a + r.q, 0)), unassigned: p.on === 1 ? by.get(null) ?? 0 : 0, variants };
  }

  /** Check that a movement for this item names a version exactly when the item keeps stock per version. */
  assertTarget(productId: string, variantId: string | null | undefined): string | null {
    const p = this.product(productId);
    if (p.on === 1) {
      if (!variantId) throw new Error(`Choose which version of ${p.name} this is for`);
    } else if (variantId) {
      throw new Error(`${p.name} does not keep stock per version`);
    }
    if (variantId && !this.db.prepare("SELECT 1 FROM variants WHERE id = ? AND product_id = ?").get(variantId, productId)) throw new Error(`That version does not belong to ${p.name}`);
    return variantId ?? null;
  }

  /** Turn it on, giving each version the stated share of the stock the item has now. */
  enable(productId: string, allocations: { variantId: string; qty: number }[]): VariantStockView {
    return this.db.transaction(() => {
      const p = this.product(productId);
      if (p.on === 1) throw new Error(`${p.name} already keeps stock per version`);
      if (p.track !== 1) throw new Error(`${p.name} does not track stock`);
      if (p.hasVariants !== 1) throw new Error(`${p.name} has no versions`);
      if (this.db.prepare("SELECT 1 FROM recipe_items WHERE product_id = ?").get(productId)) throw new Error(`${p.name} is made from a recipe, so its stock is in its ingredients`);
      const have = this.get(productId).total;
      let sum = 0;
      const seen = new Set<string>();
      for (const a of allocations) {
        if (!Number.isFinite(a.qty) || a.qty < 0) throw new Error("A version's stock must be zero or more");
        if (seen.has(a.variantId)) throw new Error("A version is listed twice");
        seen.add(a.variantId);
        if (!this.db.prepare("SELECT 1 FROM variants WHERE id = ? AND product_id = ?").get(a.variantId, productId)) throw new Error(`That version does not belong to ${p.name}`);
        sum += a.qty;
      }
      if (sum > have + 1e-9) throw new Error(`${p.name} has ${tidy(have)} in stock, not ${tidy(sum)}`);
      this.db.prepare("UPDATE products SET variant_stock = 1, updated_at = ? WHERE id = ?").run(nowIso(), productId);
      this.transfer(productId, null, allocations.filter((a) => a.qty > 0));
      return this.get(productId);
    })();
  }

  /** Put every version's stock back into the item's single stock and turn it off. */
  disable(productId: string): VariantStockView {
    return this.db.transaction(() => {
      const p = this.product(productId);
      if (p.on !== 1) throw new Error(`${p.name} does not keep stock per version`);
      const v = this.get(productId);
      for (const x of v.variants) if (Math.abs(x.stock) > 1e-12) this.transfer(productId, x.id, [{ variantId: null as never, qty: x.stock }]);
      this.db.prepare("UPDATE products SET variant_stock = 0, updated_at = ? WHERE id = ?").run(nowIso(), productId);
      return this.get(productId);
    })();
  }

  /** Move stock between a version (or the unassigned pool, null) and others; the item's total is unchanged. */
  private transfer(productId: string, from: string | null, to: { variantId: string | null; qty: number }[]): void {
    const ins = this.db.prepare("INSERT INTO stock_movements (id, product_id, qty_delta, reason, ref_type, ref_id, created_at, value_minor, variant_id) VALUES (?, ?, ?, 'variant stock', NULL, NULL, ?, 0, ?)");
    const now = nowIso();
    for (const t of to) {
      ins.run(randomUUID(), productId, -t.qty, now, from);
      ins.run(randomUUID(), productId, t.qty, now, t.variantId);
    }
  }
}
