import { randomUUID } from "node:crypto";
import type { Db } from "../db.js";
import { SELL_TYPES, type SellType } from "./types.js";
import { VariantService } from "./variants.js";
import { cleanName, nowIso, parseJson } from "./util.js";

export interface ItemCatalogFields {
  productId: string;
  name: string;
  sellType: SellType;
  hasVariants: boolean;
  available: boolean;
  active: boolean;
  attributes: Record<string, string>;
}

export interface ItemFieldsPatch {
  sellType?: SellType;
  available?: boolean;
  attributes?: Record<string, string>;
}

interface Row { id: string; name: string; sell_type: SellType; has_variants: number; available: number; active: number; attributes_json: string }

function cleanAttributes(a: Record<string, string>): Record<string, string> {
  if (a === null || typeof a !== "object" || Array.isArray(a)) throw new Error("Attributes must be a list of names and values");
  const out: Record<string, string> = {};
  const keys = Object.keys(a);
  if (keys.length > 30) throw new Error("An item can have at most 30 attributes");
  for (const k of keys) {
    const name = cleanName("Attribute name", k, 40);
    const v = a[k];
    if (typeof v !== "string") throw new Error(`The value of "${name}" must be text`);
    if (v.length > 200) throw new Error(`The value of "${name}" is too long`);
    out[name] = v.trim();
  }
  return out;
}

/** What makes an item part of the new catalogue: how it is sold, whether it is on today, its attributes. */
export class ItemCatalogService {
  private readonly variants: VariantService;
  constructor(private readonly db: Db) {
    this.variants = new VariantService(db);
  }

  get(productId: string): ItemCatalogFields | undefined {
    const r = this.db.prepare("SELECT id, name, sell_type, has_variants, available, active, attributes_json FROM products WHERE id = ? AND kind = 'product'").get(productId) as Row | undefined;
    return r
      ? { productId: r.id, name: r.name, sellType: r.sell_type, hasVariants: r.has_variants === 1, available: r.available === 1, active: r.active === 1, attributes: parseJson<Record<string, string>>(r.attributes_json, {}) }
      : undefined;
  }

  setFields(productId: string, patch: ItemFieldsPatch): ItemCatalogFields {
    const cur = this.get(productId);
    if (!cur) throw new Error("Item not found");
    if (patch.sellType !== undefined && !SELL_TYPES.includes(patch.sellType)) throw new Error("Unknown way of selling");
    const attributes = patch.attributes === undefined ? cur.attributes : cleanAttributes(patch.attributes);
    this.db
      .prepare("UPDATE products SET sell_type = ?, available = ?, attributes_json = ?, updated_at = ? WHERE id = ?")
      .run(patch.sellType ?? cur.sellType, (patch.available ?? cur.available) ? 1 : 0, JSON.stringify(attributes), nowIso(), productId);
    return this.get(productId)!;
  }

  /** Archive hides an item from selling and lists. Its sales, stock and history stay. */
  archive(productId: string): ItemCatalogFields {
    return this.setActive(productId, false);
  }

  restore(productId: string): ItemCatalogFields {
    return this.setActive(productId, true);
  }

  private setActive(productId: string, active: boolean): ItemCatalogFields {
    if (!this.get(productId)) throw new Error("Item not found");
    this.db.prepare("UPDATE products SET active = ?, updated_at = ? WHERE id = ?").run(active ? 1 : 0, nowIso(), productId);
    return this.get(productId)!;
  }

  /**
   * A new item with the same setup: price, tax, category, sell type, attributes, option groups and (optionally) variants.
   * Stock, SKU and barcode are not copied (each must be unique), and neither are recipes or sales history.
   */
  duplicate(productId: string, opts: { name?: string; withVariants?: boolean; withOptions?: boolean } = {}): { productId: string; variants: number } {
    return this.db.transaction(() => {
      const src = this.db.prepare("SELECT * FROM products WHERE id = ? AND kind = 'product'").get(productId) as Record<string, unknown> | undefined;
      if (!src) throw new Error("Item not found");
      const name = cleanName("Name", opts.name ?? `${String(src.name)} (copy)`, 120);
      const id = randomUUID();
      const now = nowIso();
      this.db
        .prepare(
          `INSERT INTO products (id, kind, sku, barcode, name, unit, category_id, price_minor, cost_minor, avg_cost, tax_rate_bp,
                                 track_stock, reorder_level, active, created_at, updated_at, is_system, sell_type, has_variants, available, attributes_json)
           VALUES (?, 'product', NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 0, ?, 0, ?, ?)`,
        )
        .run(id, name, src.unit, src.category_id, src.price_minor, src.cost_minor, src.cost_minor, src.tax_rate_bp, src.track_stock, src.reorder_level, now, now, src.sell_type, src.available, src.attributes_json);
      if (opts.withOptions !== false) {
        this.db.prepare("INSERT INTO item_option_groups (product_id, group_id, sort) SELECT ?, group_id, sort FROM item_option_groups WHERE product_id = ?").run(id, productId);
      }
      let copied = 0;
      if (opts.withVariants !== false) {
        for (const v of this.variants.list(productId, true)) {
          this.variants.saveInner({ productId: id, axes: v.axes, name: v.name, priceMinor: v.priceMinor, costMinor: v.costMinor, sort: v.sort, active: v.active, available: v.available });
          copied++;
        }
        this.variants.syncProduct(id);
      }
      return { productId: id, variants: copied };
    })();
  }
}
