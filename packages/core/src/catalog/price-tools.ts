import type { Db } from "../db.js";
import { CategoryService } from "./categories.js";
import type { VariantAxisValue } from "./types.js";
import { VariantService } from "./variants.js";
import { axisKey, nowIso, normaliseAxes, roundToStep, wholeCount, wholeMoney } from "./util.js";

export type PriceChange =
  | { mode: "percent"; /** 1000 = +10%, -2500 = -25%. */ basisPoints: number }
  | { mode: "amount"; /** Added to every price. May be negative. */ deltaMinor: number }
  | { mode: "set"; priceMinor: number };

export interface BulkPriceInput {
  /** Items to change. Give these, a category, or both. */
  productIds?: string[];
  categoryId?: string;
  /** With a category: also its subcategories (default true). */
  includeSubcategories?: boolean;
  change: PriceChange;
  /** Round each new price to the nearest multiple of this many minor units (default 1, no rounding). */
  roundTo?: number;
  /** Include archived items and variants (default false). */
  includeArchived?: boolean;
}

export interface PriceEditRow {
  kind: "item" | "variant";
  id: string;
  productId: string;
  name: string;
  fromMinor: number;
  toMinor: number;
  changed: boolean;
  /** Set when this price cannot be applied (it would go below zero). */
  error?: string;
}

export interface PriceEditResult {
  rows: PriceEditRow[];
  changedCount: number;
  errorCount: number;
}

export interface GridRowInput {
  axes: VariantAxisValue[];
  priceMinor: number;
  costMinor?: number;
  sku?: string | null;
  barcode?: string | null;
  name?: string;
}

export interface GridResultRow {
  axes: VariantAxisValue[];
  name: string;
  action: "create" | "update" | "unchanged";
  fromPriceMinor: number | null;
  toPriceMinor: number;
  error?: string;
}

export interface PriceGridResult {
  rows: GridResultRow[];
  created: number;
  updated: number;
  unchanged: number;
  errorCount: number;
}

const MAX_GRID = 500;

/** Every combination of the given axes and values, in order. Throws when there would be more than 500. */
export function gridCombinations(axes: { axis: string; values: string[] }[]): VariantAxisValue[][] {
  if (axes.length === 0) throw new Error("Add at least one axis, such as Size");
  let total = 1;
  for (const a of axes) {
    if (a.values.length === 0) throw new Error(`Add at least one value for ${a.axis}`);
    total *= a.values.length;
    if (total > MAX_GRID) throw new Error(`That makes more than ${MAX_GRID} combinations. Split it into smaller groups`);
  }
  let out: VariantAxisValue[][] = [[]];
  for (const a of axes) out = out.flatMap((prefix) => a.values.map((value) => [...prefix, { axis: a.axis, value }]));
  return out;
}

class RollBack extends Error {}

/** Changing many prices at once, always with a preview that is exactly what applying will do. */
export class PriceToolsService {
  private readonly categories: CategoryService;
  private readonly variants: VariantService;
  constructor(private readonly db: Db) {
    this.categories = new CategoryService(db);
    this.variants = new VariantService(db);
  }

  private newPrice(from: number, change: PriceChange, roundTo: number): number {
    let to: number;
    if (change.mode === "percent") to = Math.floor((from * (10_000 + change.basisPoints) + 5_000) / 10_000);
    else if (change.mode === "amount") to = from + change.deltaMinor;
    else to = change.priceMinor;
    return roundToStep(to, roundTo);
  }

  private validate(input: BulkPriceInput): { roundTo: number } {
    const c = input.change;
    if (!c || (c.mode !== "percent" && c.mode !== "amount" && c.mode !== "set")) throw new Error("Choose how to change the prices");
    if (c.mode === "percent") {
      wholeMoney("Percentage change", c.basisPoints, true);
      if (c.basisPoints <= -10_000) throw new Error("A price cannot be reduced by 100% or more. Use a set price instead");
      if (c.basisPoints > 1_000_000) throw new Error("That increase is too large");
    } else if (c.mode === "amount") wholeMoney("Amount change", c.deltaMinor, true);
    else wholeMoney("New price", c.priceMinor);
    const roundTo = input.roundTo === undefined ? 1 : wholeCount("Round to", input.roundTo, 1);
    if (!input.productIds?.length && !input.categoryId) throw new Error("Choose which items to change: a category or a list of items");
    return { roundTo };
  }

  private targets(input: BulkPriceInput): { id: string; name: string; hasVariants: boolean }[] {
    const ids = new Set<string>(input.productIds ?? []);
    if (input.categoryId) {
      if (!this.categories.get(input.categoryId)) throw new Error("Category not found");
      const cats = input.includeSubcategories === false ? [input.categoryId] : this.categories.descendantIds(input.categoryId);
      for (const c of cats) for (const r of this.db.prepare("SELECT id FROM products WHERE category_id = ?").all(c) as { id: string }[]) ids.add(r.id);
    }
    const out: { id: string; name: string; hasVariants: boolean }[] = [];
    const get = this.db.prepare("SELECT id, name, has_variants, active FROM products WHERE id = ? AND kind = 'product' AND is_system = 0");
    for (const id of ids) {
      const r = get.get(id) as { id: string; name: string; has_variants: number; active: number } | undefined;
      if (!r) throw new Error("An item in the list was not found");
      if (r.active !== 1 && !input.includeArchived) continue;
      out.push({ id: r.id, name: r.name, hasVariants: r.has_variants === 1 });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }

  /** What every affected price would become. Items with variants change their variants' prices. Nothing is saved. */
  previewBulk(input: BulkPriceInput): PriceEditResult {
    const { roundTo } = this.validate(input);
    const rows: PriceEditRow[] = [];
    const add = (r: Omit<PriceEditRow, "toMinor" | "changed" | "error">) => {
      const to = this.newPrice(r.fromMinor, input.change, roundTo);
      rows.push({ ...r, toMinor: to, changed: to !== r.fromMinor, ...(to < 0 ? { error: "This price would go below zero" } : {}) });
    };
    for (const t of this.targets(input)) {
      if (t.hasVariants) {
        for (const v of this.variants.list(t.id, input.includeArchived === true)) add({ kind: "variant", id: v.id, productId: t.id, name: `${t.name} (${v.name})`, fromMinor: v.priceMinor });
      } else {
        const p = this.db.prepare("SELECT price_minor FROM products WHERE id = ?").get(t.id) as { price_minor: number };
        add({ kind: "item", id: t.id, productId: t.id, name: t.name, fromMinor: p.price_minor });
      }
    }
    return { rows, changedCount: rows.filter((r) => r.changed).length, errorCount: rows.filter((r) => r.error).length };
  }

  /** Save the new prices, all or none. Returns exactly what `previewBulk` showed for the same input. */
  applyBulk(input: BulkPriceInput): PriceEditResult {
    return this.db.transaction((): PriceEditResult => {
      const result = this.previewBulk(input);
      if (result.errorCount > 0) {
        const first = result.rows.find((r) => r.error)!;
        throw new Error(`${result.errorCount} price${result.errorCount === 1 ? "" : "s"} would go below zero (first: ${first.name}). Nothing was changed`);
      }
      const now = nowIso();
      const item = this.db.prepare("UPDATE products SET price_minor = ?, updated_at = ? WHERE id = ?");
      const variant = this.db.prepare("UPDATE variants SET price_minor = ?, updated_at = ? WHERE id = ?");
      for (const r of result.rows) if (r.changed) (r.kind === "item" ? item : variant).run(r.toMinor, now, r.id);
      return result;
    })();
  }

  /**
   * Create or update variants for an item from a grid of combinations and prices. The preview runs the real work
   * and then undoes it, so it always matches what applying does.
   */
  previewGrid(productId: string, rows: GridRowInput[]): PriceGridResult {
    try {
      this.db.transaction(() => {
        throw Object.assign(new RollBack(), { result: this.runGrid(productId, rows) });
      })();
    } catch (e) {
      if (e instanceof RollBack) return (e as RollBack & { result: PriceGridResult }).result;
      throw e;
    }
    throw new Error("unreachable");
  }

  applyGrid(productId: string, rows: GridRowInput[]): PriceGridResult {
    return this.db.transaction((): PriceGridResult => {
      const result = this.runGrid(productId, rows);
      if (result.errorCount > 0) {
        const first = result.rows.find((r) => r.error)!;
        throw new Error(`${result.errorCount} row${result.errorCount === 1 ? "" : "s"} have a problem (first: ${first.name}: ${first.error}). Nothing was changed`);
      }
      return result;
    })();
  }

  private runGrid(productId: string, rows: GridRowInput[]): PriceGridResult {
    if (!this.db.prepare("SELECT 1 FROM products WHERE id = ? AND kind = 'product'").get(productId)) throw new Error("Item not found");
    if (!Array.isArray(rows) || rows.length === 0) throw new Error("The grid is empty");
    if (rows.length > MAX_GRID) throw new Error(`A grid can have at most ${MAX_GRID} rows`);
    const out: GridResultRow[] = [];
    const seen = new Set<string>();
    for (const [i, r] of rows.entries()) {
      let axes: VariantAxisValue[] = r.axes;
      let key = "";
      try {
        axes = normaliseAxes(r.axes);
        key = axisKey(axes);
      } catch (e) {
        out.push({ axes: r.axes ?? [], name: `Row ${i + 1}`, action: "unchanged", fromPriceMinor: null, toPriceMinor: Number(r.priceMinor) || 0, error: (e as Error).message });
        continue;
      }
      const label = axes.map((a) => a.value).join(" / ");
      if (seen.has(key)) {
        out.push({ axes, name: label, action: "unchanged", fromPriceMinor: null, toPriceMinor: r.priceMinor, error: "This combination is listed twice" });
        continue;
      }
      seen.add(key);
      const existing = this.variants.findByAxes(productId, axes);
      try {
        const saved = this.variants.saveInner({
          id: existing?.id, productId, axes, name: r.name ?? existing?.name ?? label, priceMinor: r.priceMinor,
          costMinor: r.costMinor ?? existing?.costMinor ?? 0, sku: r.sku === undefined ? existing?.sku ?? null : r.sku,
          barcode: r.barcode === undefined ? existing?.barcode ?? null : r.barcode, active: true,
        });
        const same = existing !== undefined && existing.priceMinor === saved.priceMinor && existing.costMinor === saved.costMinor && existing.name === saved.name &&
          existing.sku === saved.sku && existing.barcode === saved.barcode && existing.active;
        out.push({ axes, name: saved.name, action: existing ? (same ? "unchanged" : "update") : "create", fromPriceMinor: existing?.priceMinor ?? null, toPriceMinor: saved.priceMinor });
      } catch (e) {
        out.push({ axes, name: label, action: "unchanged", fromPriceMinor: existing?.priceMinor ?? null, toPriceMinor: r.priceMinor, error: (e as Error).message });
      }
    }
    this.variants.syncProduct(productId);
    return {
      rows: out, created: out.filter((r) => r.action === "create" && !r.error).length, updated: out.filter((r) => r.action === "update" && !r.error).length,
      unchanged: out.filter((r) => r.action === "unchanged" && !r.error).length, errorCount: out.filter((r) => r.error).length,
    };
  }
}
