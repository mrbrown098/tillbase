import { randomUUID } from "node:crypto";
import type { Db } from "../db.js";
import type { Variant, VariantAxisValue } from "./types.js";
import { axisKey, axisNames, blankToNull, cleanName, nowIso, normaliseAxes, parseJson, uniqueMessage, wholeCount, wholeMoney } from "./util.js";

interface Row {
  id: string; product_id: string; name: string; sku: string | null; barcode: string | null; price_minor: number; cost_minor: number;
  axes_json: string; sort: number; active: number; available: number;
}
const COLS = "id, product_id, name, sku, barcode, price_minor, cost_minor, axes_json, sort, active, available";
const toVariant = (r: Row): Variant => ({
  id: r.id, productId: r.product_id, name: r.name, sku: r.sku, barcode: r.barcode, priceMinor: r.price_minor, costMinor: r.cost_minor,
  axes: parseJson<VariantAxisValue[]>(r.axes_json, []), sort: r.sort, active: r.active === 1, available: r.available === 1,
});

export interface VariantInput {
  id?: string;
  productId: string;
  axes: VariantAxisValue[];
  /** Defaults to the axis values joined with " / ". */
  name?: string;
  priceMinor: number;
  costMinor?: number;
  sku?: string | null;
  barcode?: string | null;
  sort?: number;
  active?: boolean;
  available?: boolean;
}

/** One row per sellable combination of an item. The combination (its axes) is unique within the item. */
export class VariantService {
  constructor(private readonly db: Db) {}

  list(productId: string, includeInactive = false): Variant[] {
    return (this.db.prepare(`SELECT ${COLS} FROM variants WHERE product_id = ? ${includeInactive ? "" : "AND active = 1"} ORDER BY sort, lower(name), rowid`).all(productId) as Row[]).map(toVariant);
  }

  get(id: string): Variant | undefined {
    const r = this.db.prepare(`SELECT ${COLS} FROM variants WHERE id = ?`).get(id) as Row | undefined;
    return r ? toVariant(r) : undefined;
  }

  findByAxes(productId: string, axes: VariantAxisValue[]): Variant | undefined {
    const r = this.db.prepare(`SELECT ${COLS} FROM variants WHERE product_id = ? AND axis_key = ?`).get(productId, axisKey(axes)) as Row | undefined;
    return r ? toVariant(r) : undefined;
  }

  /** Keep `products.has_variants` true exactly when the item has an active variant. */
  syncProduct(productId: string): void {
    this.db
      .prepare("UPDATE products SET has_variants = EXISTS (SELECT 1 FROM variants WHERE product_id = ? AND active = 1), updated_at = ? WHERE id = ?")
      .run(productId, nowIso(), productId);
  }

  save(input: VariantInput): Variant {
    return this.db.transaction((): Variant => {
      const v = this.saveInner(input);
      this.syncProduct(v.productId);
      return v;
    })();
  }

  /** Validation and write for one variant, without syncing the product (so a grid can do it once). */
  saveInner(input: VariantInput): Variant {
    const p = this.db.prepare("SELECT id, kind, is_bundle FROM products WHERE id = ?").get(input.productId) as { id: string; kind: string; is_bundle: number } | undefined;
    if (!p || p.kind !== "product") throw new Error("Item not found");
    if (p.is_bundle === 1) throw new Error("A bundle cannot have variants. Make a separate item for each deal");
    const axes = normaliseAxes(input.axes);
    const key = axisKey(axes);
    const name = input.name === undefined || input.name.trim() === "" ? axes.map((a) => a.value).join(" / ") : cleanName("Variant name", input.name, 120);
    const price = wholeMoney("Variant price", input.priceMinor);
    const cost = wholeMoney("Variant cost", input.costMinor ?? 0);
    const sku = blankToNull(input.sku);
    const barcode = blankToNull(input.barcode);
    const sort = input.sort === undefined ? undefined : wholeCount("Sort order", input.sort, -1_000_000);

    // Every variant of an item differs along the same axes (all have Size and Colour, never some with Size only).
    const others = this.db.prepare("SELECT id, axes_json FROM variants WHERE product_id = ?" + (input.id ? " AND id <> ?" : "")).all(...(input.id ? [input.productId, input.id] : [input.productId])) as { id: string; axes_json: string }[];
    if (others.length > 0 && axisNames(parseJson<VariantAxisValue[]>(others[0]!.axes_json, [])) !== axisNames(axes)) {
      throw new Error("Every variant of an item must differ in the same ways (for example all by Size and Colour)");
    }
    this.assertCodeFree("sku", sku, input.id);
    this.assertCodeFree("barcode", barcode, input.id);

    const now = nowIso();
    try {
      if (input.id) {
        const cur = this.get(input.id);
        if (!cur || cur.productId !== input.productId) throw new Error("Variant not found");
        this.db
          .prepare("UPDATE variants SET name=?, sku=?, barcode=?, price_minor=?, cost_minor=?, axis_key=?, axes_json=?, sort=?, active=?, available=?, updated_at=? WHERE id=?")
          .run(name, sku, barcode, price, cost, key, JSON.stringify(axes), sort ?? cur.sort, input.active === undefined ? (cur.active ? 1 : 0) : input.active ? 1 : 0, input.available === undefined ? (cur.available ? 1 : 0) : input.available ? 1 : 0, now, input.id);
        return this.get(input.id)!;
      }
      const id = randomUUID();
      this.db
        .prepare(`INSERT INTO variants (${COLS}, axis_key, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(id, input.productId, name, sku, barcode, price, cost, JSON.stringify(axes), sort ?? 0, input.active === false ? 0 : 1, input.available === false ? 0 : 1, key, now, now);
      return this.get(id)!;
    } catch (e) {
      if (e instanceof Error && /idx_variants_axes|variants\.product_id, variants\.axis_key/.test(e.message)) throw new Error(`This item already has a variant for ${axes.map((a) => `${a.axis} ${a.value}`).join(", ")}`);
      throw uniqueMessage(e, "That code");
    }
  }

  setActive(id: string, active: boolean): Variant {
    const cur = this.get(id);
    if (!cur) throw new Error("Variant not found");
    this.db.transaction(() => {
      this.db.prepare("UPDATE variants SET active = ?, updated_at = ? WHERE id = ?").run(active ? 1 : 0, nowIso(), id);
      this.syncProduct(cur.productId);
    })();
    return this.get(id)!;
  }

  /** A code (SKU or barcode) must be free across all items and all variants. */
  private assertCodeFree(col: "sku" | "barcode", value: string | null, selfVariantId?: string): void {
    if (value === null) return;
    const inProducts = this.db.prepare(`SELECT 1 FROM products WHERE ${col} = ?`).get(value);
    const inVariants = this.db.prepare(`SELECT id FROM variants WHERE ${col} = ?`).get(value) as { id: string } | undefined;
    if (inProducts || (inVariants && inVariants.id !== selfVariantId)) {
      throw new Error(`The ${col === "sku" ? "SKU" : "barcode"} "${value}" is already used by another item`);
    }
  }
}
