import { randomUUID } from "node:crypto";
import type { Db } from "./db.js";
import { InventoryService, tidy } from "./inventory.js";
import { VariantStockService } from "./catalog/variant-stock.js";

/** Retail pack, phase 1: extra barcodes, items sold by weight, stock counts. No product, brand or price is assumed anywhere here. */

const clean = (s: string | null | undefined, max = 200): string | null => {
  const t = (s ?? "").trim();
  if (t.length > max) throw new Error(`Keep that to ${max} characters or fewer`);
  return t || null;
};

// ---------------------------------------------------------------- barcodes

export interface ItemBarcode { barcode: string; productId: string; variantId: string | null; createdAt: string }
const MAX_EXTRA_CODES = 20;

export class BarcodeService {
  constructor(private readonly db: Db, private readonly clock: () => Date = () => new Date()) {}

  /** Normalise what a scanner or a person typed: trimmed, no inner line breaks, a sane length. */
  static normalise(code: string): string {
    const c = (code ?? "").trim();
    if (!c) throw new Error("Enter a barcode");
    if (c.length > 64) throw new Error("A barcode can be at most 64 characters");
    if (/[\u0000-\u001f\u007f]/.test(c)) throw new Error("A barcode cannot contain control characters");
    return c;
  }

  list(productId: string): ItemBarcode[] {
    return this.db.prepare("SELECT barcode, product_id AS productId, variant_id AS variantId, created_at AS createdAt FROM product_barcodes WHERE product_id = ? ORDER BY created_at, rowid").all(productId) as ItemBarcode[];
  }

  add(productId: string, code: string, variantId?: string | null): ItemBarcode {
    const barcode = BarcodeService.normalise(code);
    return this.db.transaction(() => {
      const p = this.db.prepare("SELECT name, kind FROM products WHERE id = ? AND is_system = 0").get(productId) as { name: string; kind: string } | undefined;
      if (!p) throw new Error("Product not found");
      if (p.kind !== "product") throw new Error(`${p.name} is an ingredient and is not scanned at the till`);
      if (variantId && !this.db.prepare("SELECT 1 FROM variants WHERE id = ? AND product_id = ?").get(variantId, productId)) throw new Error(`That version does not belong to ${p.name}`);
      if (this.list(productId).length >= MAX_EXTRA_CODES) throw new Error(`An item can have at most ${MAX_EXTRA_CODES} extra barcodes`);
      const row: ItemBarcode = { barcode, productId, variantId: variantId ?? null, createdAt: this.clock().toISOString() };
      try {
        this.db.prepare("INSERT INTO product_barcodes (barcode, product_id, variant_id, created_at) VALUES (?, ?, ?, ?)").run(row.barcode, row.productId, row.variantId, row.createdAt);
      } catch (e) {
        if (/already used|UNIQUE|PRIMARY/i.test((e as Error).message)) throw new Error(`The barcode ${barcode} is already used by another item`);
        throw e;
      }
      return row;
    })();
  }

  /** Items can also have the code in `products.barcode` / `variants.barcode`; those are changed by editing the item. */
  remove(code: string): ItemBarcode {
    const barcode = BarcodeService.normalise(code);
    const row = this.db.prepare("SELECT barcode, product_id AS productId, variant_id AS variantId, created_at AS createdAt FROM product_barcodes WHERE barcode = ?").get(barcode) as ItemBarcode | undefined;
    if (!row) throw new Error("That barcode is not an extra barcode of any item");
    this.db.prepare("DELETE FROM product_barcodes WHERE barcode = ?").run(barcode);
    return row;
  }
}

// ---------------------------------------------------------------- weighing

const WEIGHT_UNITS = ["kg", "g", "lb", "oz", "l", "ml"] as const;
export type WeightUnit = (typeof WEIGHT_UNITS)[number];
export const isWeightUnit = (u: string): u is WeightUnit => (WEIGHT_UNITS as readonly string[]).includes(u.toLowerCase());
const PER_BASE: Record<WeightUnit, [string, number]> = { kg: ["mass-metric", 1], g: ["mass-metric", 0.001], lb: ["mass-imp", 1], oz: ["mass-imp", 1 / 16], l: ["volume", 1], ml: ["volume", 0.001] };

export interface ScaleReading { qty: number; unit: WeightUnit; stable: boolean; text: string }

/**
 * Read what a scale (or a person) sent as text, e.g. "1.234", "1,234 kg", "ST,GS,+001.234kg", "250 g".
 * Returns the number and its unit. A unit-less number is taken to be in the item's own unit. Output of "US" (unstable) is refused by `weigh`.
 * This understands common plain-text formats only; it has not been tried on a particular scale model.
 */
export function parseScaleReading(text: string, defaultUnit: WeightUnit): ScaleReading {
  const raw = String(text ?? "");
  if (raw.length > 80) throw new Error("That does not look like a scale reading");
  const stable = !/(^|[^a-z])US([^a-z]|$)/.test(raw.toUpperCase());
  const m = raw.match(/([+-]?)\s*(\d+(?:[.,]\d+)?|[.,]\d+)\s*(kg|g|lb|lbs|oz|ml|l)?(?![a-z])/i);
  if (!m) throw new Error("No weight found in the scale reading");
  if (m[1] === "-") throw new Error("The scale shows a negative weight");
  const n = Number(m[2]!.replace(",", ".").replace(/^\./, "0."));
  if (!Number.isFinite(n)) throw new Error("No weight found in the scale reading");
  const u = (m[3] ? m[3].toLowerCase().replace("lbs", "lb") : defaultUnit) as WeightUnit;
  return { qty: n, unit: u, stable, text: raw.trim() };
}

/** Convert a reading to the item's unit, to the gram (3 decimals). Refuses mass for a volume item and the like. */
export function convertReading(r: ScaleReading, to: WeightUnit): number {
  const [kindA, fa] = PER_BASE[r.unit];
  const [kindB, fb] = PER_BASE[to];
  if (kindA !== kindB) throw new Error(`The scale shows ${r.unit} but this item is sold by ${to}`);
  const qty = Math.round((r.qty * fa / fb) * 1000) / 1000;
  return qty;
}

export interface Weighing { productId: string; name: string; unit: WeightUnit; qty: number; unitPriceMinor: number; lineTotalMinor: number }

export class WeighService {
  constructor(private readonly db: Db) {}

  setSoldByWeight(productId: string, on: boolean): void {
    const p = this.db.prepare("SELECT name, unit, kind FROM products WHERE id = ? AND is_system = 0").get(productId) as { name: string; unit: string; kind: string } | undefined;
    if (!p) throw new Error("Product not found");
    if (on) {
      if (p.kind !== "product") throw new Error(`${p.name} is an ingredient and is not sold at the till`);
      if (!isWeightUnit(p.unit)) throw new Error(`Set the unit of ${p.name} to one of ${WEIGHT_UNITS.join(", ")} first; its price is per that unit`);
      if (this.db.prepare("SELECT 1 FROM bundle_slots WHERE bundle_id = ? LIMIT 1").get(productId)) throw new Error(`${p.name} is a bundle and cannot be sold by weight`);
    }
    this.db.prepare("UPDATE products SET sold_by_weight = ?, updated_at = ? WHERE id = ?").run(on ? 1 : 0, new Date().toISOString(), productId);
  }

  /** Turn a scale reading into a quantity and a line total at the item's price per unit. Does not sell anything. */
  weigh(productId: string, reading: string | number): Weighing {
    const p = this.db.prepare("SELECT id, name, unit, price_minor AS price, sold_by_weight AS w FROM products WHERE id = ? AND active = 1").get(productId) as { id: string; name: string; unit: string; price: number; w: number } | undefined;
    if (!p) throw new Error("Product not found");
    if (p.w !== 1) throw new Error(`${p.name} is not set to be sold by weight`);
    const unit = p.unit.toLowerCase() as WeightUnit;
    const r = typeof reading === "number" ? { qty: reading, unit, stable: true, text: String(reading) } : parseScaleReading(reading, unit);
    if (!r.stable) throw new Error("The scale is not steady yet. Wait for it to settle");
    const qty = convertReading(r, unit);
    if (!(qty > 0)) throw new Error("Put the item on the scale: the weight is zero");
    if (qty > 100_000) throw new Error("That weight is too large to be right");
    const total = Math.round(qty * p.price);
    if (total < 1) throw new Error("That weight comes to no money at this price");
    return { productId: p.id, name: p.name, unit, qty, unitPriceMinor: p.price, lineTotalMinor: total };
  }
}

// ---------------------------------------------------------------- stock counts

export type CountStatus = "open" | "posted" | "cancelled";
export interface CountLine { id: string; productId: string; variantId: string | null; name: string; unit: string; expectedQty: number; countedQty: number | null; differenceQty: number | null; countedAt: string | null; adjustedQty: number | null }
export interface CountSummary { id: string; number: string; name: string; status: CountStatus; note: string | null; createdAt: string; closedAt: string | null; lines: number; counted: number; differences: number }
export interface CountDetail extends CountSummary { userId: string | null; closedBy: string | null; rows: CountLine[] }
export interface CountScope { name: string; categoryId?: string | null; productIds?: string[]; note?: string | null; userId?: string | null; includeZero?: boolean }

const MAX_LINES = 5000;

export class StockCountService {
  private readonly inv: InventoryService;
  constructor(private readonly db: Db, private readonly clock: () => Date = () => new Date()) { this.inv = new InventoryService(db, clock); }

  /** Make a count sheet: every tracked, sellable, active item in the scope, one line per version when stock is kept per version. Expected quantities are frozen now. */
  create(input: CountScope): CountDetail {
    const name = clean(input.name, 80);
    if (!name) throw new Error("Give the count a name");
    return this.db.transaction(() => {
      const where = ["p.active = 1", "p.track_stock = 1", "p.is_system = 0", "p.kind = 'product'"];
      const args: unknown[] = [];
      if (input.categoryId) { where.push("p.category_id = ?"); args.push(input.categoryId); }
      if (input.productIds?.length) { where.push(`p.id IN (${input.productIds.map(() => "?").join(",")})`); args.push(...input.productIds); }
      const prods = this.db.prepare(`SELECT p.id, p.name, p.unit, p.variant_stock AS vs FROM products p WHERE ${where.join(" AND ")} ORDER BY p.name`).all(...args) as { id: string; name: string; unit: string; vs: number }[];
      const stock = this.db.prepare("SELECT COALESCE(SUM(qty_delta), 0) AS q FROM stock_movements WHERE product_id = ? AND variant_id IS ?");
      const lines: { productId: string; variantId: string | null; name: string; unit: string; expected: number }[] = [];
      for (const p of prods) {
        if (p.vs === 1) {
          for (const v of this.db.prepare("SELECT id, name FROM variants WHERE product_id = ? AND active = 1 ORDER BY sort, rowid").all(p.id) as { id: string; name: string }[]) {
            lines.push({ productId: p.id, variantId: v.id, name: `${p.name} (${v.name})`, unit: p.unit, expected: tidy((stock.get(p.id, v.id) as { q: number }).q) });
          }
        } else lines.push({ productId: p.id, variantId: null, name: p.name, unit: p.unit, expected: tidy((stock.get(p.id, null) as { q: number }).q) });
      }
      const use = input.includeZero === false ? lines.filter((l) => l.expected !== 0) : lines;
      if (use.length === 0) throw new Error("No items to count in that selection");
      if (use.length > MAX_LINES) throw new Error(`A count sheet can have at most ${MAX_LINES} lines. Count by category instead`);
      const n = (this.db.prepare("SELECT COUNT(*) AS n FROM stock_counts").get() as { n: number }).n + 1;
      const id = randomUUID();
      const now = this.clock().toISOString();
      this.db.prepare("INSERT INTO stock_counts (id, number, name, status, note, user_id, created_at) VALUES (?, ?, ?, 'open', ?, ?, ?)").run(id, `SC-${String(n).padStart(6, "0")}`, name, clean(input.note, 500), input.userId ?? null, now);
      const ins = this.db.prepare("INSERT INTO stock_count_lines (id, count_id, product_id, variant_id, name, unit, expected_qty) VALUES (?, ?, ?, ?, ?, ?, ?)");
      for (const l of use) ins.run(randomUUID(), id, l.productId, l.variantId, l.name, l.unit, l.expected);
      return this.get(id);
    })();
  }

  list(status?: CountStatus): CountSummary[] {
    const rows = this.db.prepare(`SELECT c.id FROM stock_counts c ${status ? "WHERE c.status = ?" : ""} ORDER BY c.created_at DESC, c.rowid DESC LIMIT 200`).all(...(status ? [status] : [])) as { id: string }[];
    return rows.map((r) => this.summary(r.id));
  }

  get(id: string): CountDetail {
    const s = this.summary(id);
    const c = this.db.prepare("SELECT user_id AS userId, closed_by AS closedBy FROM stock_counts WHERE id = ?").get(id) as { userId: string | null; closedBy: string | null };
    return { ...s, ...c, rows: this.rows(id) };
  }

  private summary(id: string): CountSummary {
    const c = this.db.prepare("SELECT id, number, name, status, note, created_at AS createdAt, closed_at AS closedAt FROM stock_counts WHERE id = ?").get(id) as Omit<CountSummary, "lines" | "counted" | "differences"> | undefined;
    if (!c) throw new Error("Stock count not found");
    const t = this.db.prepare("SELECT COUNT(*) AS lines, COUNT(counted_qty) AS counted, COALESCE(SUM(CASE WHEN counted_qty IS NOT NULL AND ABS(counted_qty - expected_qty) > 1e-9 THEN 1 ELSE 0 END), 0) AS differences FROM stock_count_lines WHERE count_id = ?").get(id) as { lines: number; counted: number; differences: number };
    return { ...c, ...t };
  }

  private rows(id: string): CountLine[] {
    const rs = this.db.prepare("SELECT id, product_id AS productId, variant_id AS variantId, name, unit, expected_qty AS expectedQty, counted_qty AS countedQty, counted_at AS countedAt, adjusted_qty AS adjustedQty FROM stock_count_lines WHERE count_id = ? ORDER BY name, rowid").all(id) as Omit<CountLine, "differenceQty">[];
    return rs.map((r) => ({ ...r, differenceQty: r.countedQty === null ? null : tidy(r.countedQty - r.expectedQty) }));
  }

  private open(id: string): void {
    const c = this.db.prepare("SELECT status FROM stock_counts WHERE id = ?").get(id) as { status: CountStatus } | undefined;
    if (!c) throw new Error("Stock count not found");
    if (c.status !== "open") throw new Error(`This count is already ${c.status === "posted" ? "posted" : "cancelled"}`);
  }

  /** Record what was counted for one line. `add` adds to what is there (counting a shelf in several passes). */
  record(countId: string, key: { lineId?: string; productId?: string; variantId?: string | null }, qty: number, opts: { add?: boolean; userId?: string | null } = {}): CountLine {
    if (!Number.isFinite(qty) || qty < 0) throw new Error("A counted quantity must be zero or more");
    if (Math.abs(qty * 1000 - Math.round(qty * 1000)) > 1e-6) throw new Error("Use at most 3 decimals");
    return this.db.transaction(() => {
      this.open(countId);
      const line = (key.lineId
        ? this.db.prepare("SELECT id, counted_qty AS c FROM stock_count_lines WHERE id = ? AND count_id = ?").get(key.lineId, countId)
        : this.db.prepare("SELECT id, counted_qty AS c FROM stock_count_lines WHERE count_id = ? AND product_id = ? AND variant_id IS ?").get(countId, key.productId ?? "", key.variantId ?? null)) as { id: string; c: number | null } | undefined;
      if (!line) throw new Error("That item is not on this count sheet");
      const next = tidy(opts.add ? (line.c ?? 0) + qty : qty);
      this.db.prepare("UPDATE stock_count_lines SET counted_qty = ?, counted_at = ?, counted_by = ? WHERE id = ?").run(next, this.clock().toISOString(), opts.userId ?? null, line.id);
      return this.rows(countId).find((r) => r.id === line.id)!;
    })();
  }

  /** Forget the count of one line (it goes back to "not counted"). */
  clear(countId: string, lineId: string): void {
    this.db.transaction(() => {
      this.open(countId);
      const r = this.db.prepare("UPDATE stock_count_lines SET counted_qty = NULL, counted_at = NULL, counted_by = NULL WHERE id = ? AND count_id = ?").run(lineId, countId);
      if (r.changes !== 1) throw new Error("That line is not on this count sheet");
    })();
  }

  /**
   * Post the count: each counted line whose count differs from the frozen expected quantity gets one stock movement of the difference
   * (reason "stock count", so it shows as shrinkage or a gain). Lines nobody counted are left alone, unless `uncountedAsZero`.
   * The adjustment is counted minus the quantity expected when the sheet was made, so sales made since then are not undone.
   */
  post(countId: string, opts: { userId?: string | null; uncountedAsZero?: boolean } = {}): CountDetail {
    return this.db.transaction(() => {
      this.open(countId);
      const c = this.get(countId);
      const now = this.clock().toISOString();
      const setAdj = this.db.prepare("UPDATE stock_count_lines SET adjusted_qty = ? WHERE id = ?");
      const vs = new VariantStockService(this.db);
      for (const l of c.rows) {
        const counted = l.countedQty ?? (opts.uncountedAsZero ? 0 : null);
        if (counted === null) continue;
        const diff = tidy(counted - l.expectedQty);
        if (diff !== 0) {
          vs.assertTarget(l.productId, l.variantId);
          this.inv.adjust(l.productId, diff, "stock count", { type: "stock_count", id: countId }, undefined, l.variantId);
        }
        setAdj.run(diff, l.id);
      }
      this.db.prepare("UPDATE stock_counts SET status = 'posted', closed_at = ?, closed_by = ? WHERE id = ?").run(now, opts.userId ?? null, countId);
      return this.get(countId);
    })();
  }

  cancel(countId: string, userId?: string | null): CountDetail {
    this.open(countId);
    this.db.prepare("UPDATE stock_counts SET status = 'cancelled', closed_at = ?, closed_by = ? WHERE id = ?").run(this.clock().toISOString(), userId ?? null, countId);
    return this.get(countId);
  }

  /** A printable sheet with blank boxes. Plain text, fixed width. */
  sheetText(countId: string, width = 40): string {
    const c = this.get(countId);
    const w = Math.max(24, Math.min(width, 80));
    const out = [c.name, `${c.number}  ${c.createdAt.slice(0, 10)}`, "-".repeat(w)];
    for (const r of c.rows) {
      const head = r.name.length > w - 2 ? `${r.name.slice(0, w - 3)}…` : r.name;
      out.push(head, `  counted: ________  (${r.unit})`);
    }
    out.push("-".repeat(w), `${c.lines} lines`);
    return out.join("\n");
  }
}
