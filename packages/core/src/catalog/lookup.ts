import type { Db } from "../db.js";

/** What a scanned or typed code or a search resolves to: an item and, when it is a variant, which one. */
export interface ItemLookup {
  productId: string;
  /** Null for an item with no variants, or when only the item matched (the till then asks which variant). */
  variantId: string | null;
  matchedOn: "barcode" | "sku" | "name";
}

const likeOf = (w: string) => `%${w.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/**
 * Exact barcode, then exact SKU, among variants and items that can be sold. A variant's code returns the variant
 * and its item; an item's code returns the item (with `variantId` null).
 */
export function lookupCode(db: Db, code: string): ItemLookup | undefined {
  const c = code.trim();
  if (!c) return undefined;
  for (const col of ["barcode", "sku"] as const) {
    const v = db
      .prepare(`SELECT v.id, v.product_id FROM variants v JOIN products p ON p.id = v.product_id WHERE v.${col} = ? AND v.active = 1 AND p.active = 1 AND p.kind = 'product' AND p.is_system = 0`)
      .get(c) as { id: string; product_id: string } | undefined;
    if (v) return { productId: v.product_id, variantId: v.id, matchedOn: col };
    const p = db.prepare(`SELECT id FROM products WHERE ${col} = ? AND active = 1 AND kind = 'product' AND is_system = 0`).get(c) as { id: string } | undefined;
    if (p) return { productId: p.id, variantId: null, matchedOn: col };
  }
  // Extra codes added to an item (or one of its versions).
  const x = db
    .prepare("SELECT b.product_id AS pid, b.variant_id AS vid FROM product_barcodes b JOIN products p ON p.id = b.product_id LEFT JOIN variants v ON v.id = b.variant_id WHERE b.barcode = ? AND p.active = 1 AND p.kind = 'product' AND p.is_system = 0 AND (b.variant_id IS NULL OR v.active = 1)")
    .get(c) as { pid: string; vid: string | null } | undefined;
  if (x) return { productId: x.pid, variantId: x.vid, matchedOn: "barcode" };
  return undefined;
}

/**
 * Search by words (all must match) over item name, SKU, barcode and variant name, SKU, barcode. An item whose own
 * fields match every word comes back once, with no variant; a variant is returned when its own fields are needed
 * for the match ("item l" finds the L variant of an item called Item).
 */
export function searchItems(db: Db, query: string, limit = 50): ItemLookup[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6);
  if (words.length === 0) return [];
  const pf = (w: string) => `(p.name LIKE ${w} ESCAPE '\\' OR p.sku LIKE ${w} ESCAPE '\\' OR p.barcode LIKE ${w} ESCAPE '\\')`;
  const vf = (w: string) => `(v.name LIKE ${w} ESCAPE '\\' OR v.sku LIKE ${w} ESCAPE '\\' OR v.barcode LIKE ${w} ESCAPE '\\')`;
  const cond = words.map(() => `(${pf("?")} OR ${vf("?")})`).join(" AND ");
  const args: string[] = [];
  for (const w of words) args.push(likeOf(w), likeOf(w), likeOf(w), likeOf(w), likeOf(w), likeOf(w));
  const rows = db
    .prepare(
      `SELECT p.id pid, p.name pname, p.sku psku, p.barcode pbar, v.id vid, v.name vname, v.sku vsku, v.barcode vbar
         FROM products p LEFT JOIN variants v ON v.product_id = p.id AND v.active = 1
        WHERE p.active = 1 AND p.kind = 'product' AND p.is_system = 0 AND ${cond}
        ORDER BY lower(p.name), p.rowid, v.sort, lower(v.name) LIMIT 2000`,
    )
    .all(...args) as { pid: string; pname: string; psku: string | null; pbar: string | null; vid: string | null; vname: string | null; vsku: string | null; vbar: string | null }[];
  const has = (hay: (string | null)[], w: string) => hay.some((h) => (h ?? "").toLowerCase().includes(w));
  const out: ItemLookup[] = [];
  const itemDone = new Set<string>();
  for (const r of rows) {
    const productFields = [r.pname, r.psku, r.pbar];
    const variantFields = [r.vname, r.vsku, r.vbar];
    const byItem = words.every((w) => has(productFields, w));
    const kind = (): "barcode" | "sku" | "name" => (words.some((w) => (r.vbar ?? r.pbar ?? "").toLowerCase() === w) ? "barcode" : words.some((w) => (r.vsku ?? r.psku ?? "").toLowerCase() === w) ? "sku" : "name");
    if (byItem) {
      if (!itemDone.has(r.pid)) {
        itemDone.add(r.pid);
        out.push({ productId: r.pid, variantId: null, matchedOn: kind() });
      }
    } else if (r.vid && words.every((w) => has(productFields, w) || has(variantFields, w))) {
      out.push({ productId: r.pid, variantId: r.vid, matchedOn: kind() });
    }
    if (out.length >= limit) break;
  }
  return out;
}
