import { randomUUID } from "node:crypto";
import type { Db } from "../db.js";
import { detectDelimiter, formatCsv, parseCsv } from "../csv.js";
import { normalizeHeading, parseAmountToMinor, parseCsvBoolean, parsePercentToBp } from "../product-csv.js";
import { ProductService } from "../products.js";
import { CategoryService } from "./categories.js";
import { ItemCatalogService } from "./items.js";
import { SELL_TYPES, type SellType, type VariantAxisValue } from "./types.js";
import { VariantService } from "./variants.js";
import { VariantStockService } from "./variant-stock.js";
import { InventoryService } from "../inventory.js";
import { axisKey, nowIso } from "./util.js";

/**
 * Catalogue CSV, version 2 (docs/catalog-csv.md). One row per sellable thing: a variant of an item, or an item that
 * has no variants. Importing is one transaction; a preview runs exactly the same code and then rolls back, so what the
 * preview says is what the import does. Every import that saves something is recorded so the last one can be undone.
 */
export const CATALOG_CSV_COLUMNS = [
  "item_id", "item", "category", "sell_type", "unit", "tax_percent",
  "track_stock", "option1_name", "option1_value", "sku", "barcode", "price", "cost", "active", "available",
] as const;

export const MAX_CSV_AXES = 6;

export interface CatalogCsvIssue {
  /** Counts the header as row 1, like a spreadsheet. 0 for a problem with the file itself. */
  row: number;
  column?: string;
  severity: "error" | "warning";
  message: string;
}

export type CatalogCsvAction = "create" | "update" | "unchanged" | "skipped" | "error";

export interface CatalogCsvRow {
  row: number;
  item: string;
  /** The variant's name (its axis values), or null for an item with no variants. */
  variant: string | null;
  action: CatalogCsvAction;
  message?: string;
}

export interface CatalogCsvOptions {
  dryRun?: boolean;
  delimiter?: string;
  decimalComma?: boolean;
  /** Change items and variants that already exist. Default true. When false they are skipped. */
  updateExisting?: boolean;
  /** "abort" (default): one bad row and nothing is saved. "skip": save the good rows. */
  onError?: "abort" | "skip";
  /** Remembered with the batch so a person can see what the import was and which backup came first. */
  fileName?: string;
  backupName?: string | null;
  user?: { id: string; name: string };
}

export interface CatalogCsvResult {
  dryRun: boolean;
  rowsTotal: number;
  itemsCreated: number;
  itemsUpdated: number;
  variantsCreated: number;
  variantsUpdated: number;
  categoriesCreated: number;
  /** Rows whose `version_stock` changed a version's stock level (each is one stock adjustment, undone with the import). */
  stockChanged: number;
  unchanged: number;
  skipped: number;
  failed: number;
  rows: CatalogCsvRow[];
  issues: CatalogCsvIssue[];
  /** True for a preview, and for an import that was refused because of bad rows. */
  nothingWritten: boolean;
  /** The undo record of a real import that saved something. */
  batchId: string | null;
}

export interface CatalogImportBatch {
  id: string;
  createdAt: string;
  userName: string | null;
  fileName: string | null;
  rowsTotal: number;
  created: number;
  updated: number;
  skipped: number;
  backupName: string | null;
  undoneAt: string | null;
}

export interface CatalogUndoResult {
  batchId: string;
  /** Items, variants and categories removed again because the import had created them. */
  removed: number;
  /** Items and variants put back as they were before the import. */
  restored: number;
  /** Categories the import created that are in use now, so they stay. */
  kept: number;
  /** Versions whose stock level was put back by reversing the import's stock adjustments. */
  stockRestored: number;
}

type Entity = "category" | "product" | "variant";
const TABLE: Record<Entity, string> = { category: "categories", product: "products", variant: "variants" };

class RowError extends Error {
  constructor(message: string, readonly column?: string) {
    super(message);
  }
}
class Rollback extends Error {}

const FIELD_ALIASES: Record<string, string[]> = {
  item_id: ["item_id", "id", "product_id"],
  item: ["item", "name", "item_name", "product", "product_name"],
  category: ["category", "category_path"],
  sell_type: ["sell_type", "sold_as"],
  unit: ["unit"],
  tax_percent: ["tax_percent", "tax", "tax_rate", "vat", "gst"],
  sku: ["sku", "code", "item_code"],
  barcode: ["barcode", "ean", "upc"],
  price: ["price", "sale_price", "selling_price"],
  cost: ["cost", "cost_price"],
  track_stock: ["track_stock", "track_inventory", "manage_stock"],
  active: ["active", "is_active"],
  available: ["available"],
  version_stock: ["version_stock", "stock_per_version", "variant_stock"],
};
const ALIAS_TO_FIELD = new Map<string, string>();
for (const [field, names] of Object.entries(FIELD_ALIASES)) for (const n of names) ALIAS_TO_FIELD.set(n, field);

const tidy = (n: number): number => Math.round(n * 1e6) / 1e6;

const stripUpdated = (json: string | null): string | null => {
  if (json === null) return null;
  const o = JSON.parse(json) as Record<string, unknown>;
  delete o.updated_at;
  return JSON.stringify(o);
};

interface ItemSeen { row: number; category: string; sellType: string; unit: string; tax: string; track: string; mode: "simple" | "variants" }

export class CatalogCsvService {
  private readonly products: ProductService;
  private readonly categories: CategoryService;
  private readonly items: ItemCatalogService;
  private readonly variants: VariantService;

  constructor(private readonly db: Db) {
    this.products = new ProductService(db);
    this.categories = new CategoryService(db);
    this.items = new ItemCatalogService(db);
    this.variants = new VariantService(db);
  }

  // ---- Export -----------------------------------------------------------------------------------------------

  templateCsv(opts: { bom?: boolean } = {}): string {
    // Clearly invented examples: a plain item, then one item with two variants.
    const rows = [
      this.header(1),
      ["", "Item A", "Group A", "standard", "pcs", "0", "yes", "", "", "A-100", "", "10.00", "4.00", "yes", "yes"],
      ["", "Item B", "Group A > Group B", "standard", "pcs", "0", "yes", "Size", "S", "B-S", "", "12.00", "5.00", "yes", "yes"],
      ["", "Item B", "", "", "", "", "", "Size", "M", "B-M", "", "14.00", "6.00", "yes", "yes"],
    ];
    return formatCsv(rows, { bom: opts.bom });
  }

  private header(axes: number, withVersionStock = false): string[] {
    const h = ["item_id", "item", "category", "sell_type", "unit", "tax_percent", "track_stock"];
    for (let i = 1; i <= axes; i++) h.push(`option${i}_name`, `option${i}_value`);
    h.push("sku", "barcode", "price", "cost", "active", "available");
    if (withVersionStock) h.push("version_stock");
    return h;
  }

  /**
   * `versionStock` adds the optional `version_stock` column: the stock level of each version of an item that keeps stock per version
   * (blank for every other row). Off by default, so an export is the same as before unless it is asked for.
   */
  exportCsv(opts: { bom?: boolean; delimiter?: string; versionStock?: boolean } = {}): string {
    const catPath = this.categoryPaths();
    const prods = this.db
      .prepare("SELECT id, name, unit, category_id, price_minor, cost_minor, tax_rate_bp, track_stock, sku, barcode, active, sell_type, available, variant_stock FROM products WHERE kind = 'product' ORDER BY lower(name), rowid")
      .all() as { variant_stock: number; id: string; name: string; unit: string; category_id: string | null; price_minor: number; cost_minor: number; tax_rate_bp: number; track_stock: number; sku: string | null; barcode: string | null; active: number; sell_type: string; available: number }[];
    const allVariants = this.db
      .prepare("SELECT id, product_id, name, sku, barcode, price_minor, cost_minor, axes_json, active, available FROM variants ORDER BY product_id, sort, lower(name), rowid")
      .all() as { id: string; product_id: string; name: string; sku: string | null; barcode: string | null; price_minor: number; cost_minor: number; axes_json: string; active: number; available: number }[];
    const byProduct = new Map<string, typeof allVariants>();
    let axes = 1;
    for (const v of allVariants) {
      const list = byProduct.get(v.product_id) ?? [];
      list.push(v);
      byProduct.set(v.product_id, list);
      axes = Math.max(axes, (JSON.parse(v.axes_json) as unknown[]).length);
    }
    const money = (n: number) => (n / 100).toFixed(2);
    const tax = (bp: number) => String(bp / 100);
    const yn = (n: number) => (n === 1 ? "yes" : "no");
    const out: (string | number)[][] = [this.header(axes, opts.versionStock === true)];
    const stockOf = new Map<string, number>();
    if (opts.versionStock) {
      for (const r of this.db.prepare("SELECT variant_id AS v, SUM(qty_delta) AS q FROM stock_movements WHERE variant_id IS NOT NULL GROUP BY variant_id").all() as { v: string; q: number }[]) stockOf.set(r.v, tidy(r.q));
    }
    const extra = (on: boolean, variantId?: string): string[] => (opts.versionStock ? [on && variantId ? String(stockOf.get(variantId) ?? 0) : ""] : []);
    for (const p of prods) {
      const head = [p.id, p.name, p.category_id ? catPath.get(p.category_id) ?? "" : "", p.sell_type, p.unit, tax(p.tax_rate_bp), yn(p.track_stock)];
      const vs = byProduct.get(p.id);
      if (!vs) {
        out.push([...head, ...new Array(axes * 2).fill(""), p.sku ?? "", p.barcode ?? "", money(p.price_minor), money(p.cost_minor), yn(p.active), yn(p.available), ...extra(false)]);
        continue;
      }
      for (const v of vs) {
        const ax = JSON.parse(v.axes_json) as VariantAxisValue[];
        const cells: string[] = [];
        for (let i = 0; i < axes; i++) cells.push(ax[i]?.axis ?? "", ax[i]?.value ?? "");
        out.push([...head, ...cells, v.sku ?? "", v.barcode ?? "", money(v.price_minor), money(v.cost_minor), yn(p.active === 1 && v.active === 1 ? 1 : 0), yn(p.available === 1 && v.available === 1 ? 1 : 0), ...extra(p.variant_stock === 1, v.id)]);
      }
    }
    return formatCsv(out, { bom: opts.bom, delimiter: opts.delimiter });
  }

  private categoryPaths(): Map<string, string> {
    const all = this.categories.list(true);
    const byId = new Map(all.map((c) => [c.id, c]));
    const out = new Map<string, string>();
    for (const c of all) {
      const names: string[] = [];
      for (let cur: typeof c | undefined = c; cur && names.length < 8; cur = cur.parentId ? byId.get(cur.parentId) : undefined) names.unshift(cur.name);
      out.set(c.id, names.join(" > "));
    }
    return out;
  }

  // ---- Import -----------------------------------------------------------------------------------------------

  importCsv(text: string, opts: CatalogCsvOptions = {}): CatalogCsvResult {
    const dryRun = opts.dryRun === true;
    const result: CatalogCsvResult = {
      dryRun, rowsTotal: 0, itemsCreated: 0, itemsUpdated: 0, variantsCreated: 0, variantsUpdated: 0, categoriesCreated: 0, stockChanged: 0,
      unchanged: 0, skipped: 0, failed: 0, rows: [], issues: [], nothingWritten: true, batchId: null,
    };
    const delimiter = opts.delimiter ?? detectDelimiter(text);
    const decimalComma = opts.decimalComma ?? delimiter === ";";
    const table = parseCsv(text, { delimiter }).filter((r) => r.some((c) => c.trim() !== ""));
    if (table.length === 0) {
      result.issues.push({ row: 0, severity: "error", message: "The file is empty" });
      result.failed = 1;
      return result;
    }
    const mapped = this.mapHeader(table[0]!, result.issues);
    if (!mapped) {
      result.failed = 1;
      return result;
    }
    const dataRows = table.slice(1);
    result.rowsTotal = dataRows.length;
    const onError = opts.onError ?? "abort";
    const updateExisting = opts.updateExisting ?? true;

    const run = () => {
      const ctx = new Run(this.db, this.products, this.categories, this.items, this.variants, mapped, decimalComma, updateExisting, newBatchId);
      dataRows.forEach((cells, i) => {
        const rowNo = i + 2;
        const label = ctx.labelOf(cells);
        // One row is its own savepoint: a bad row leaves nothing behind, whatever happens to the rest.
        try {
          const outcome = this.db.transaction(() => ctx.applyRow(rowNo, cells))();
          if (outcome.action === "skipped") result.skipped++;
          else if (outcome.action === "unchanged") result.unchanged++;
          result.rows.push({ row: rowNo, item: label.item, variant: outcome.variant ?? label.variant, action: outcome.action, ...(outcome.message ? { message: outcome.message } : {}) });
          ctx.commitRow();
        } catch (e) {
          ctx.dropRow();
          const msg = e instanceof Error ? e.message : String(e);
          result.failed++;
          result.rows.push({ row: rowNo, item: label.item, variant: label.variant, action: "error", message: msg });
          result.issues.push({ row: rowNo, ...(e instanceof RowError && e.column ? { column: e.column } : {}), severity: "error", message: msg });
        }
      });
      result.itemsCreated = ctx.counts.itemsCreated;
      result.itemsUpdated = ctx.counts.itemsUpdated;
      result.variantsCreated = ctx.counts.variantsCreated;
      result.variantsUpdated = ctx.counts.variantsUpdated;
      result.categoriesCreated = ctx.counts.categoriesCreated;
      result.stockChanged = ctx.counts.stockChanged;
      return ctx;
    };

    // Preview and import share `run`. A preview, and an import with errors in "abort" mode, are rolled back.
    // (Errors are only known after the rows ran, so the abort case rolls back by throwing.)
    let batchId: string | null = null;
    const newBatchId = randomUUID(); // the import's stock adjustments carry it, so undo can find them
    try {
      this.db.transaction(() => {
        const ctx = run();
        const bad = result.failed > 0 && onError === "abort";
        if (dryRun || bad) throw new Rollback();
        const changes = ctx.changes();
        if (changes.length > 0 || result.stockChanged > 0) {
          batchId = newBatchId;
          this.db
            .prepare("INSERT INTO menu_import_batches (id, created_at, user_id, user_name, file_name, rows_total, created, updated, skipped, backup_name) VALUES (?,?,?,?,?,?,?,?,?,?)")
            .run(batchId, nowIso(), opts.user?.id ?? null, opts.user?.name ?? null, (opts.fileName ?? "").slice(0, 120) || null, dataRows.length,
              result.itemsCreated + result.variantsCreated, result.itemsUpdated + result.variantsUpdated, result.skipped + result.failed, opts.backupName ?? null);
          const ins = this.db.prepare("INSERT INTO menu_import_changes (batch_id, seq, entity, entity_id, action, before_json, after_json) VALUES (?,?,?,?,?,?,?)");
          changes.forEach((c, seq) => ins.run(batchId, seq, c.entity, c.id, c.action, c.before, c.after));
        }
      })();
      result.nothingWritten = batchId === null;
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
      result.nothingWritten = true;
    }
    result.batchId = batchId;
    return result;
  }

  private mapHeader(header: string[], issues: CatalogCsvIssue[]): MappedHeader | null {
    const fields = new Map<string, number>();
    const axes = new Map<number, { name?: number; value?: number }>();
    header.forEach((raw, idx) => {
      const key = normalizeHeading(raw);
      if (!key) return;
      const ax = /^option_?(\d)_(name|value)$/.exec(key);
      if (ax) {
        const n = Number(ax[1]);
        const slot = axes.get(n) ?? {};
        if (slot[ax[2] as "name" | "value"] !== undefined) issues.push({ row: 1, column: raw, severity: "error", message: `The column "${raw}" appears twice` });
        slot[ax[2] as "name" | "value"] = idx;
        axes.set(n, slot);
        return;
      }
      const field = ALIAS_TO_FIELD.get(key);
      if (!field) {
        issues.push({ row: 1, column: raw, severity: "warning", message: `The column "${raw}" is not used and was ignored` });
        return;
      }
      if (fields.has(field)) issues.push({ row: 1, column: raw, severity: "error", message: `Two columns mean "${field}" ("${raw}" is the second)` });
      else fields.set(field, idx);
    });
    for (const [n, s] of axes) {
      if (s.name === undefined || s.value === undefined) issues.push({ row: 1, severity: "error", message: `Option ${n} needs both an option${n}_name and an option${n}_value column` });
      if (n < 1 || n > MAX_CSV_AXES) issues.push({ row: 1, severity: "error", message: `Options go from 1 to ${MAX_CSV_AXES}` });
    }
    if (!fields.has("item")) issues.push({ row: 1, severity: "error", message: 'The file needs an "item" column (the name of the item)' });
    if (!fields.has("price")) issues.push({ row: 1, severity: "error", message: 'The file needs a "price" column' });
    if (issues.some((i) => i.severity === "error")) return null;
    const pairs = [...axes.entries()].sort((a, b) => a[0] - b[0]).map(([, s]) => ({ name: s.name!, value: s.value! }));
    return { fields, axes: pairs };
  }

  // ---- Undo -------------------------------------------------------------------------------------------------

  /** The most recent import that saved something and has not been undone, or undefined. */
  lastBatch(): CatalogImportBatch | undefined {
    const r = this.db
      .prepare("SELECT id, created_at, user_name, file_name, rows_total, created, updated, skipped, backup_name, undone_at FROM menu_import_batches WHERE undone_at IS NULL ORDER BY created_at DESC, rowid DESC LIMIT 1")
      .get() as { id: string; created_at: string; user_name: string | null; file_name: string | null; rows_total: number; created: number; updated: number; skipped: number; backup_name: string | null; undone_at: string | null } | undefined;
    if (!r) return undefined;
    return { id: r.id, createdAt: r.created_at, userName: r.user_name, fileName: r.file_name, rowsTotal: r.rows_total, created: r.created, updated: r.updated, skipped: r.skipped, backupName: r.backup_name, undoneAt: r.undone_at };
  }

  /**
   * Undo the last import, all or nothing. It is refused when something it created has been sold, stocked or
   * used on an order since, or when something it changed has been edited since, because undoing would lose that.
   */
  undoLast(): CatalogUndoResult {
    return this.db.transaction((): CatalogUndoResult => {
      const batch = this.lastBatch();
      if (!batch) throw new Error("There is no import to undo");
      const changes = this.db
        .prepare("SELECT entity, entity_id, action, before_json, after_json FROM menu_import_changes WHERE batch_id = ? ORDER BY seq")
        .all(batch.id) as { entity: Entity; entity_id: string; action: "created" | "updated"; before_json: string | null; after_json: string }[];

      const changedVariants = new Set(changes.filter((c) => c.entity === "variant").map((c) => c.entity_id));
      const clashes: string[] = [];
      for (const c of changes) {
        const now = this.snapshot(c.entity, c.entity_id);
        if (stripUpdated(now) !== stripUpdated(c.after_json)) clashes.push(`${this.labelOf(c.entity, c.after_json)} was changed after the import`);
        else if (c.action === "created" && this.isUsed(c.entity, c.entity_id, changedVariants)) clashes.push(`${this.labelOf(c.entity, c.after_json)} has been used since the import`);
      }
      // Stock this import set: refused when that version's stock has moved since (a sale, a delivery, a count), because putting it back would undo those.
      const moved = this.db.prepare("SELECT product_id AS productId, variant_id AS variantId, SUM(qty_delta) AS qty, MAX(rowid) AS lastRow FROM stock_movements WHERE ref_type = 'csv_import' AND ref_id = ? GROUP BY product_id, variant_id")
        .all(batch.id) as { productId: string; variantId: string | null; qty: number; lastRow: number }[];
      for (const m of moved) {
        const later = this.db.prepare("SELECT 1 FROM stock_movements WHERE product_id = ? AND variant_id IS ? AND rowid > ? LIMIT 1").get(m.productId, m.variantId, m.lastRow);
        if (later) {
          const nm = (this.db.prepare("SELECT name FROM products WHERE id = ?").get(m.productId) as { name: string } | undefined)?.name ?? "An item";
          const vn = m.variantId ? (this.db.prepare("SELECT name FROM variants WHERE id = ?").get(m.variantId) as { name: string } | undefined)?.name : undefined;
          clashes.push(`The stock of ${nm}${vn ? ` (${vn})` : ""} has changed since the import`);
        }
      }
      if (clashes.length > 0) {
        const shown = clashes.slice(0, 5).join("; ");
        throw new Error(`This import can no longer be undone: ${shown}${clashes.length > 5 ? ` (and ${clashes.length - 5} more)` : ""}.`);
      }

      let removed = 0, restored = 0, kept = 0, stockRestored = 0;
      const inventory = new InventoryService(this.db);
      for (const m of moved) {
        if (Math.abs(m.qty) < 1e-9) continue;
        inventory.adjust(m.productId, tidy(-m.qty), "csv import undone", { type: "csv_undo", id: batch.id }, undefined, m.variantId);
        stockRestored++;
      }
      const order: Entity[] = ["variant", "product"];
      // Created rows go in dependency order (variants, then items, then categories, deepest category first).
      for (const entity of order) {
        const mine = changes.filter((c) => c.entity === entity);
        if (entity === "category") mine.reverse();
        for (const c of mine) {
          if (c.action === "created") {
            if (entity === "category" && this.categoryInUse(c.entity_id)) {
              kept++;
              continue;
            }
            this.db.prepare(`DELETE FROM ${TABLE[entity]} WHERE id = ?`).run(c.entity_id);
            removed++;
          }
        }
      }
      for (const c of changes) {
        if (c.action !== "updated") continue;
        this.restoreRow(c.entity, c.entity_id, JSON.parse(c.before_json ?? "{}") as Record<string, unknown>);
        restored++;
      }
      // Categories last: an item that was moved into one is back in its old category by now.
      for (const c of changes.filter((x) => x.entity === "category" && x.action === "created").reverse()) {
        if (this.categoryInUse(c.entity_id)) kept++;
        else {
          this.db.prepare("DELETE FROM categories WHERE id = ?").run(c.entity_id);
          removed++;
        }
      }
      // Items whose variants came or went must agree with their variants again.
      for (const c of changes) if (c.entity === "product" && c.action === "updated") this.variants.syncProduct(c.entity_id);
      this.db.prepare("UPDATE menu_import_batches SET undone_at = ? WHERE id = ?").run(nowIso(), batch.id);
      return { batchId: batch.id, removed, restored, kept, stockRestored };
    })();
  }

  snapshot(entity: Entity, id: string): string | null {
    const r = this.db.prepare(`SELECT * FROM ${TABLE[entity]} WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    return r ? JSON.stringify(r) : null;
  }

  private labelOf(entity: Entity, json: string): string {
    const o = JSON.parse(json) as { name?: string };
    return `${entity === "product" ? "Item" : entity === "variant" ? "Variant" : "Category"} "${o.name ?? "?"}"`;
  }

  private isUsed(entity: Entity, id: string, importVariants: Set<string>): boolean {
    const has = (sql: string) => this.db.prepare(sql).get(id) !== undefined;
    if (entity === "product") {
      return has("SELECT 1 FROM sale_items WHERE product_id = ? LIMIT 1") || has("SELECT 1 FROM order_items WHERE product_id = ? LIMIT 1")
        || has("SELECT 1 FROM stock_movements WHERE product_id = ? LIMIT 1") || has("SELECT 1 FROM item_option_groups WHERE product_id = ? LIMIT 1")
        || (this.db.prepare("SELECT id FROM variants WHERE product_id = ?").all(id) as { id: string }[]).some((v) => !importVariants.has(v.id));
    }
    if (entity === "variant") return has("SELECT 1 FROM sale_items WHERE variant_id = ? LIMIT 1") || has("SELECT 1 FROM order_items WHERE variant_id = ? LIMIT 1");
    return false;
  }

  private categoryInUse(id: string): boolean {
    return this.db.prepare("SELECT 1 FROM products WHERE category_id = ? LIMIT 1").get(id) !== undefined
      || this.db.prepare("SELECT 1 FROM categories WHERE parent_id = ? LIMIT 1").get(id) !== undefined
      || this.db.prepare("SELECT 1 FROM category_option_groups WHERE category_id = ? LIMIT 1").get(id) !== undefined;
  }

  private restoreRow(entity: Entity, id: string, before: Record<string, unknown>): void {
    const table = TABLE[entity];
    const known = new Set((this.db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name));
    const cols = Object.keys(before).filter((k) => k !== "id" && known.has(k));
    if (cols.length === 0) return;
    this.db.prepare(`UPDATE ${table} SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`).run(...cols.map((c) => before[c] as never), id);
  }
}

interface MappedHeader {
  fields: Map<string, number>;
  axes: { name: number; value: number }[];
}

interface Touch { entity: Entity; id: string; action: "created" | "updated"; before: string | null }

/** The state of one import while it runs: caches, what each item looked like in the file, and what changed. */
class Run {
  readonly counts = { itemsCreated: 0, itemsUpdated: 0, variantsCreated: 0, variantsUpdated: 0, categoriesCreated: 0, stockChanged: 0 };
  private readonly inventory: InventoryService;
  private readonly versionStock: VariantStockService;
  private readonly namesToIds = new Map<string, string[]>();
  private readonly seen = new Map<string, ItemSeen>();
  private readonly firstTouch = new Map<string, Touch>();
  private rowTouches: Touch[] = [];
  private rowSeen: [string, ItemSeen][] = [];
  private rowCounts = { ...this.counts };

  constructor(
    private readonly db: Db,
    private readonly products: ProductService,
    private readonly categories: CategoryService,
    private readonly items: ItemCatalogService,
    private readonly variants: VariantService,
    private readonly h: MappedHeader,
    private readonly decimalComma: boolean,
    private readonly updateExisting: boolean,
    private readonly batchId: string,
  ) {
    this.inventory = new InventoryService(db);
    this.versionStock = new VariantStockService(db);
    for (const r of db.prepare("SELECT id, name FROM products WHERE kind = 'product'").all() as { id: string; name: string }[]) {
      const k = r.name.trim().toLowerCase();
      this.namesToIds.set(k, [...(this.namesToIds.get(k) ?? []), r.id]);
    }
  }

  private cell(cells: string[], field: string): string {
    const i = this.h.fields.get(field);
    return i === undefined ? "" : (cells[i] ?? "").trim();
  }

  private axesOf(cells: string[]): VariantAxisValue[] {
    const out: VariantAxisValue[] = [];
    this.h.axes.forEach((a, n) => {
      const name = (cells[a.name] ?? "").trim();
      const value = (cells[a.value] ?? "").trim();
      if (!name && !value) return;
      if (!name || !value) throw new RowError(`Option ${n + 1} needs both a name and a value (or leave both empty)`, `option${n + 1}_${name ? "value" : "name"}`);
      out.push({ axis: name, value });
    });
    return out;
  }

  labelOf(cells: string[]): { item: string; variant: string | null } {
    let variant: string | null = null;
    try {
      const ax = this.axesOf(cells);
      if (ax.length) variant = ax.map((a) => a.value).join(" / ");
    } catch { /* the row's own error is reported when it is applied */ }
    return { item: this.cell(cells, "item"), variant };
  }

  private money(cells: string[], field: "price" | "cost"): number | undefined {
    const raw = this.cell(cells, field);
    if (!raw) return undefined;
    try {
      return parseAmountToMinor(raw, { decimalComma: this.decimalComma });
    } catch (e) {
      throw new RowError(`${field === "price" ? "Price" : "Cost"}: ${e instanceof Error ? e.message : String(e)}`, field);
    }
  }

  /** The `version_stock` cell: a stock level, zero or more. undefined when the cell is empty or the file has no such column. */
  private stockLevel(cells: string[]): number | undefined {
    const raw = this.cell(cells, "version_stock");
    if (!raw) return undefined;
    const text = this.decimalComma ? raw.replace(/\./g, "").replace(",", ".") : raw.replace(/,/g, "");
    const n = /^\d+(\.\d+)?$/.test(text) ? Number(text) : NaN;
    if (!Number.isFinite(n) || n > 1e9) throw new RowError(`version_stock: "${raw}" is not a stock level (a number, zero or more)`, "version_stock");
    return tidy(n);
  }

  private yesNo(cells: string[], field: "active" | "available" | "track_stock"): boolean | undefined {
    const raw = this.cell(cells, field);
    if (!raw) return undefined;
    try {
      return parseCsvBoolean(raw);
    } catch (e) {
      throw new RowError(`${field}: ${e instanceof Error ? e.message : String(e)}`, field);
    }
  }

  // Touch bookkeeping -------------------------------------------------------------------------------------

  private touch(entity: Entity, id: string, action: "created" | "updated", before: string | null): void {
    this.rowTouches.push({ entity, id, action, before });
  }
  private snap(entity: Entity, id: string): string | null {
    const r = this.db.prepare(`SELECT * FROM ${TABLE[entity]} WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    return r ? JSON.stringify(r) : null;
  }

  commitRow(): void {
    for (const t of this.rowTouches) {
      const key = `${t.entity}:${t.id}`;
      if (!this.firstTouch.has(key)) this.firstTouch.set(key, t);
    }
    for (const [k, v] of this.rowSeen) this.seen.set(k, v);
    this.rowTouches = [];
    this.rowSeen = [];
    Object.assign(this.counts, this.rowCounts);
  }

  /** A failed row: its database changes were rolled back, so forget what it noted and what it counted. */
  dropRow(): void {
    this.rowTouches = [];
    this.rowSeen = [];
    this.rowCounts = { ...this.counts };
    // Names created by the failed row are no longer in the database.
    for (const [k, ids] of this.namesToIds) {
      const alive = ids.filter((id) => this.db.prepare("SELECT 1 FROM products WHERE id = ?").get(id) !== undefined);
      if (alive.length === 0) this.namesToIds.delete(k);
      else if (alive.length !== ids.length) this.namesToIds.set(k, alive);
    }
  }

  /** What the import changed, each with its state before and its final state. Unchanged rows are left out. */
  changes(): { entity: Entity; id: string; action: "created" | "updated"; before: string | null; after: string }[] {
    const out: { entity: Entity; id: string; action: "created" | "updated"; before: string | null; after: string }[] = [];
    for (const t of this.firstTouch.values()) {
      const after = this.snap(t.entity, t.id);
      if (after === null) continue;
      if (t.action === "updated" && stripUpdated(t.before) === stripUpdated(after)) continue;
      out.push({ entity: t.entity, id: t.id, action: t.action, before: t.before, after });
    }
    return out;
  }

  // One row ------------------------------------------------------------------------------------------------

  applyRow(rowNo: number, cells: string[]): { action: CatalogCsvAction; variant?: string | null; message?: string } {
    this.rowCounts = { ...this.counts };
    const name = this.cell(cells, "item").replace(/\s+/g, " ");
    const itemId = this.cell(cells, "item_id");
    if (!name) throw new RowError("The item name is empty", "item");
    if (name.length > 120) throw new RowError("The item name is too long (at most 120 characters)", "item");
    const axes = this.axesOf(cells);
    const price = this.money(cells, "price");
    const cost = this.money(cells, "cost");
    const active = this.yesNo(cells, "active");
    const available = this.yesNo(cells, "available");
    const sku = this.cell(cells, "sku") || undefined;
    const barcode = this.cell(cells, "barcode") || undefined;
    const category = this.cell(cells, "category");
    const unit = this.cell(cells, "unit");
    const trackStock = this.yesNo(cells, "track_stock");
    const stockLevel = this.stockLevel(cells);
    if (stockLevel !== undefined && axes.length === 0) throw new RowError("version_stock is for the versions of an item; this item has none", "version_stock");
    const taxRaw = this.cell(cells, "tax_percent");
    const sellRaw = this.cell(cells, "sell_type");
    let sellType: SellType | undefined;
    if (sellRaw) {
      const s = sellRaw.toLowerCase().replace(/[\s-]+/g, "_");
      if (!(SELL_TYPES as readonly string[]).includes(s)) throw new RowError(`"${sellRaw}" is not a way of selling (use ${SELL_TYPES.join(", ")})`, "sell_type");
      sellType = s as SellType;
    }
    let taxRateBp: number | undefined;
    if (taxRaw) {
      try {
        taxRateBp = parsePercentToBp(taxRaw);
      } catch (e) {
        throw new RowError(`Tax: ${e instanceof Error ? e.message : String(e)}`, "tax_percent");
      }
    }

    // Find the item: by id when the file has one, otherwise by name.
    let productId: string | undefined;
    if (itemId) {
      const r = this.db.prepare("SELECT id FROM products WHERE id = ? AND kind = 'product'").get(itemId) as { id: string } | undefined;
      if (!r) throw new RowError("No item has this item_id", "item_id");
      productId = r.id;
    } else {
      const ids = this.namesToIds.get(name.toLowerCase()) ?? [];
      if (ids.length > 1) throw new RowError(`More than one item is called "${name}"; add its item_id to choose one`, "item");
      productId = ids[0];
    }
    const key = productId ? `id:${productId}` : `name:${name.toLowerCase()}`;
    const mode: "simple" | "variants" = axes.length > 0 ? "variants" : "simple";
    const first = this.seen.get(key);
    if (first) {
      const clash = (label: string, now: string, was: string, column: string) => {
        if (now && now.toLowerCase() !== was.toLowerCase()) throw new RowError(`${label} differs from row ${first.row} for the same item`, column);
      };
      clash("The category", category, first.category, "category");
      clash("The way of selling", sellRaw, first.sellType, "sell_type");
      clash("The unit", unit, first.unit, "unit");
      clash("The tax", taxRaw, first.tax, "tax_percent");
      clash("Track stock", this.cell(cells, "track_stock"), first.track, "track_stock");
      if (first.mode !== mode) throw new RowError(`This item has rows with and without options (see row ${first.row}); every row of an item must be the same kind`);
    }

    if (productId && !this.updateExisting) return { action: "skipped", message: "Already exists, and updating existing items is off" };

    const categoryId = category && !first ? this.resolveCategory(category) : undefined;
    let action: CatalogCsvAction = "unchanged";
    const changed = () => { if (action !== "create") action = "update"; };

    if (!productId) {
      if (price === undefined) throw new RowError("A new item needs a price", "price");
      if (mode === "simple") this.assertCodeFree(sku, barcode);
      const p = this.products.create({
        name, priceMinor: price, unit: unit || undefined, categoryId: categoryId ?? null, costMinor: mode === "simple" ? cost ?? 0 : 0,
        taxRateBp: taxRateBp ?? 0, trackStock: trackStock ?? true, sku: mode === "simple" ? sku ?? null : null, barcode: mode === "simple" ? barcode ?? null : null,
      });
      productId = p.id;
      this.touch("product", p.id, "created", null);
      this.namesToIds.set(name.toLowerCase(), [...(this.namesToIds.get(name.toLowerCase()) ?? []), p.id]);
      this.rowCounts.itemsCreated++;
      action = "create";
      if (sellType || (mode === "simple" && available !== undefined)) this.items.setFields(p.id, { ...(sellType ? { sellType } : {}), ...(mode === "simple" && available !== undefined ? { available } : {}) });
      if (mode === "simple" && active === false) this.products.update(p.id, { active: false });
    } else if (!first) {
      const cur = this.db.prepare("SELECT * FROM products WHERE id = ?").get(productId) as Record<string, unknown>;
      const before = JSON.stringify(cur);
      this.touch("product", productId, "updated", before);
      const patch: Record<string, unknown> = {};
      if (itemId && name.toLowerCase() !== String(cur.name).toLowerCase()) patch.name = name;
      if (categoryId !== undefined) patch.categoryId = categoryId;
      if (unit) patch.unit = unit;
      if (taxRateBp !== undefined) patch.taxRateBp = taxRateBp;
      if (trackStock !== undefined) patch.trackStock = trackStock;
      if (mode === "simple") {
        if (price !== undefined) patch.priceMinor = price;
        if (cost !== undefined) patch.costMinor = cost;
        if (sku !== undefined && sku !== cur.sku) { this.assertCodeFree(sku, undefined, productId); patch.sku = sku; }
        if (barcode !== undefined && barcode !== cur.barcode) { this.assertCodeFree(undefined, barcode, productId); patch.barcode = barcode; }
        if (active !== undefined) patch.active = active;
      }
      if (Object.keys(patch).length > 0) this.products.update(productId, patch as never);
      if (sellType || (mode === "simple" && available !== undefined)) this.items.setFields(productId, { ...(sellType ? { sellType } : {}), ...(mode === "simple" && available !== undefined ? { available } : {}) });
      if (stripUpdated(this.snap("product", productId)) !== stripUpdated(before)) { changed(); this.rowCounts.itemsUpdated++; }
    } else if (mode === "simple") {
      // A second row for a plain item: only the row-level columns can differ, and they are the item's.
      throw new RowError(`This item already has a row (row ${first.row}); plain items have one row`);
    }

    let variantName: string | null = null;
    if (mode === "variants") {
      const cur = this.variants.findByAxes(productId, axes);
      if (cur) {
        this.touch("variant", cur.id, "updated", this.snap("variant", cur.id));
        const before = this.snap("variant", cur.id);
        const v = this.variants.saveInner({
          id: cur.id, productId, axes, name: cur.name, priceMinor: price ?? cur.priceMinor, costMinor: cost ?? cur.costMinor,
          sku: sku ?? cur.sku, barcode: barcode ?? cur.barcode, active: active ?? cur.active, available: available ?? cur.available,
        });
        variantName = v.name;
        if (stripUpdated(this.snap("variant", cur.id)) !== stripUpdated(before)) { changed(); this.rowCounts.variantsUpdated++; }
      } else {
        if (price === undefined) throw new RowError("A new variant needs a price", "price");
        const v = this.variants.saveInner({ productId, axes, priceMinor: price, costMinor: cost ?? 0, sku: sku ?? null, barcode: barcode ?? null, active: active ?? true, available: available ?? true });
        variantName = v.name;
        this.touch("variant", v.id, "created", null);
        this.rowCounts.variantsCreated++;
        if (action !== "create") action = "create";
      }
      this.variants.syncProduct(productId);
      if (stockLevel !== undefined) {
        const variantId = (this.variants.findByAxes(productId, axes) ?? { id: "" }).id;
        const p = this.db.prepare("SELECT name, variant_stock AS isOn FROM products WHERE id = ?").get(productId) as { name: string; isOn: number };
        if (p.isOn !== 1) throw new RowError(`${p.name} does not keep stock per version yet. Switch that on for the item (Stock) before giving version stock in a file`, "version_stock");
        const have = this.versionStock.get(productId).variants.find((v) => v.id === variantId)?.stock ?? 0;
        const delta = tidy(stockLevel - have);
        if (delta !== 0) {
          this.inventory.adjust(productId, delta, "csv import", { type: "csv_import", id: this.batchId }, undefined, variantId);
          this.rowCounts.stockChanged++;
          if (action === "unchanged") { action = "update"; this.rowCounts.variantsUpdated++; }
        }
      }
    }

    this.rowSeen.push([key, first ?? { row: rowNo, category, sellType: sellRaw, unit, tax: taxRaw, track: this.cell(cells, "track_stock"), mode }]);
    // The same item without an id on later rows is found through its name, which now exists.
    if (!itemId) this.rowSeen.push([`id:${productId}`, first ?? { row: rowNo, category, sellType: sellRaw, unit, tax: taxRaw, track: this.cell(cells, "track_stock"), mode }]);
    return { action, variant: variantName };
  }

  private assertCodeFree(sku?: string, barcode?: string, selfProductId?: string): void {
    for (const [col, v] of [["sku", sku], ["barcode", barcode]] as const) {
      if (!v) continue;
      const p = this.db.prepare(`SELECT id FROM products WHERE ${col} = ?`).get(v) as { id: string } | undefined;
      const inVariant = this.db.prepare(`SELECT 1 FROM variants WHERE ${col} = ?`).get(v);
      if ((p && p.id !== selfProductId) || inVariant) throw new RowError(`The ${col === "sku" ? "SKU" : "barcode"} "${v}" is already used by another item`, col);
    }
  }

  /** "Group A > Group B": each name is found (category names are unique) or created under the one before it. */
  private resolveCategory(path: string): string {
    const parts = path.split(">").map((p) => p.trim().replace(/\s+/g, " "));
    if (parts.some((p) => !p) || parts.length > 4) throw new RowError('The category must look like "Group" or "Group > Subgroup" (at most 4 levels)', "category");
    let parentId: string | null = null;
    for (const part of parts) {
      const found = this.db.prepare("SELECT id, parent_id, active FROM categories WHERE lower(name) = lower(?)").get(part) as { id: string; parent_id: string | null; active: number } | undefined;
      if (found) {
        if (found.parent_id !== parentId) throw new RowError(`The category "${part}" already exists in a different place`, "category");
        if (found.active === 0) throw new RowError(`The category "${part}" is archived; restore it first`, "category");
        parentId = found.id;
        continue;
      }
      try {
        const c = this.categories.save({ name: part, parentId });
        this.touch("category", c.id, "created", null);
        this.rowCounts.categoriesCreated++;
        parentId = c.id;
      } catch (e) {
        throw new RowError(e instanceof Error ? e.message : String(e), "category");
      }
    }
    return parentId!;
  }
}

/** Used by tests and the benchmark: the axis key of a row, however it was typed. */
export const csvAxisKey = (axes: VariantAxisValue[]): string => axisKey(axes);
