import { randomUUID } from "node:crypto";
import type { Db } from "../db.js";
import { cleanName, nowIso, wholeCount, wholeMoney } from "./util.js";

/**
 * Bundles (deals): an item sold at one fixed price, made of slots that are each filled with one of a few
 * choices. The bundle has one tax rate (its own); components are never charged on top. See docs/bundles.md.
 */
export interface BundleChoice {
  id: string;
  productId: string;
  variantId: string | null;
  /** The component as it is called today, e.g. "Item B (L)". */
  name: string;
  /** Added to the bundle's price, per bundle, when this choice is picked. 0 for the included choices. */
  upchargeMinor: number;
  isDefault: boolean;
  sort: number;
}
export interface BundleSlot {
  id: string;
  name: string;
  /** How many of the chosen component one bundle contains. */
  qty: number;
  sort: number;
  choices: BundleChoice[];
}
export interface Bundle {
  productId: string;
  slots: BundleSlot[];
}

export interface BundleChoiceInput {
  id?: string;
  productId: string;
  variantId?: string | null;
  upchargeMinor?: number;
  isDefault?: boolean;
}
export interface BundleSlotInput {
  id?: string;
  name: string;
  qty?: number;
  choices: BundleChoiceInput[];
}
export interface BundleInput {
  slots: BundleSlotInput[];
}

interface ChoiceRow { id: string; slot_id: string; product_id: string; variant_id: string | null; upcharge_minor: number; is_default: number; sort: number; pname: string; vname: string | null }

export class BundleService {
  constructor(private readonly db: Db) {}

  isBundle(productId: string): boolean {
    return (this.db.prepare("SELECT is_bundle FROM products WHERE id = ?").get(productId) as { is_bundle: number } | undefined)?.is_bundle === 1;
  }

  /** The bundle's slots and choices, or undefined when the item is not a bundle. */
  get(productId: string): Bundle | undefined {
    if (!this.isBundle(productId)) return undefined;
    const slots = this.db.prepare("SELECT id, name, qty, sort FROM bundle_slots WHERE bundle_id = ? ORDER BY sort, rowid").all(productId) as { id: string; name: string; qty: number; sort: number }[];
    const choices = this.db
      .prepare(
        `SELECT c.id, c.slot_id, c.product_id, c.variant_id, c.upcharge_minor, c.is_default, c.sort, p.name AS pname, v.name AS vname
           FROM bundle_choices c JOIN bundle_slots s ON s.id = c.slot_id JOIN products p ON p.id = c.product_id LEFT JOIN variants v ON v.id = c.variant_id
          WHERE s.bundle_id = ? ORDER BY c.sort, c.rowid`,
      )
      .all(productId) as ChoiceRow[];
    return {
      productId,
      slots: slots.map((s) => ({
        ...s,
        choices: choices.filter((c) => c.slot_id === s.id).map((c) => ({
          id: c.id, productId: c.product_id, variantId: c.variant_id, name: c.vname ? `${c.pname} (${c.vname})` : c.pname,
          upchargeMinor: c.upcharge_minor, isDefault: c.is_default === 1, sort: c.sort,
        })),
      })),
    };
  }

  /**
   * Make the item a bundle, or change its slots. The whole definition is replaced in one transaction.
   * Rules: a bundle has no variants and is not itself a component; every slot has at least one choice and at
   * most one default; a variant choice names a variant of that item and an item that has variants must name one;
   * and every component has the bundle's tax rate (one rate per bundle in this release).
   */
  save(productId: string, input: BundleInput): Bundle {
    const slotsIn = input?.slots;
    if (!Array.isArray(slotsIn) || slotsIn.length === 0) throw new Error("A bundle needs at least one slot");
    if (slotsIn.length > 20) throw new Error("A bundle can have at most 20 slots");
    return this.db.transaction((): Bundle => {
      const p = this.db.prepare("SELECT id, name, kind, has_variants, tax_rate_bp, is_system FROM products WHERE id = ?").get(productId) as { id: string; name: string; kind: string; has_variants: number; tax_rate_bp: number; is_system: number } | undefined;
      if (!p || p.kind !== "product" || p.is_system === 1) throw new Error("Item not found");
      if (p.has_variants === 1) throw new Error("An item with variants cannot be a bundle. Make a separate item for the deal");
      const usedAsComponent = this.db.prepare("SELECT 1 FROM bundle_choices WHERE product_id = ?").get(productId);
      if (usedAsComponent) throw new Error("This item is a choice inside another bundle, so it cannot be a bundle itself");

      const names = new Set<string>();
      const prepared = slotsIn.map((s, si) => {
        const name = cleanName("Slot name", s.name, 60);
        if (names.has(name.toLowerCase())) throw new Error(`Two slots are called "${name}"`);
        names.add(name.toLowerCase());
        const qty = wholeCount("Slot quantity", s.qty ?? 1, 1);
        if (!Array.isArray(s.choices) || s.choices.length === 0) throw new Error(`"${name}" needs at least one choice`);
        if (s.choices.length > 40) throw new Error(`"${name}" has too many choices (at most 40)`);
        const seen = new Set<string>();
        let defaults = 0;
        const choices = s.choices.map((c, ci) => {
          const comp = this.db.prepare("SELECT id, name, kind, active, has_variants, tax_rate_bp, is_system, is_bundle FROM products WHERE id = ?").get(c.productId) as { id: string; name: string; kind: string; active: number; has_variants: number; tax_rate_bp: number; is_system: number; is_bundle: number } | undefined;
          if (!comp || comp.kind !== "product" || comp.is_system === 1) throw new Error(`A choice in "${name}" is not an item that can be sold`);
          if (comp.id === productId) throw new Error("A bundle cannot contain itself");
          if (comp.is_bundle === 1) throw new Error(`${comp.name} is a bundle; a bundle cannot contain another bundle`);
          const variantId = c.variantId ?? null;
          let label = comp.name;
          if (variantId) {
            const v = this.db.prepare("SELECT name FROM variants WHERE id = ? AND product_id = ?").get(variantId, comp.id) as { name: string } | undefined;
            if (!v) throw new Error(`That version does not belong to ${comp.name}`);
            label = `${comp.name} (${v.name})`;
          } else if (comp.has_variants === 1) {
            throw new Error(`${comp.name} has versions. Choose which version goes in "${name}"`);
          }
          if (comp.tax_rate_bp !== p.tax_rate_bp) {
            throw new Error(`BUNDLE_MIXED_TAX: ${label} is taxed at ${comp.tax_rate_bp / 100}% but ${p.name} is taxed at ${p.tax_rate_bp / 100}%. A bundle has one tax rate in this release, so give them the same rate`);
          }
          const key = `${comp.id}\u0000${variantId ?? ""}`;
          if (seen.has(key)) throw new Error(`${label} is listed twice in "${name}"`);
          seen.add(key);
          if (c.isDefault) defaults++;
          return { id: c.id ?? randomUUID(), productId: comp.id, variantId, upcharge: wholeMoney("Upcharge", c.upchargeMinor ?? 0), isDefault: c.isDefault === true, sort: ci, label };
        });
        if (defaults > 1) throw new Error(`"${name}" has more than one default choice`);
        return { id: s.id ?? randomUUID(), name, qty, sort: si, choices };
      });

      const now = nowIso();
      this.db.prepare("DELETE FROM bundle_choices WHERE slot_id IN (SELECT id FROM bundle_slots WHERE bundle_id = ?)").run(productId);
      this.db.prepare("DELETE FROM bundle_slots WHERE bundle_id = ?").run(productId);
      const insSlot = this.db.prepare("INSERT INTO bundle_slots (id, bundle_id, name, qty, sort) VALUES (?,?,?,?,?)");
      const insChoice = this.db.prepare("INSERT INTO bundle_choices (id, slot_id, product_id, variant_id, upcharge_minor, is_default, sort) VALUES (?,?,?,?,?,?,?)");
      for (const s of prepared) {
        insSlot.run(s.id, productId, s.name, s.qty, s.sort);
        for (const c of s.choices) insChoice.run(c.id, s.id, c.productId, c.variantId, c.upcharge, c.isDefault ? 1 : 0, c.sort);
      }
      this.db.prepare("UPDATE products SET is_bundle = 1, updated_at = ? WHERE id = ?").run(now, productId);
      return this.get(productId)!;
    })();
  }

  /** The item becomes an ordinary item again. Past sales keep what they were made of. */
  clear(productId: string): void {
    this.db.transaction(() => {
      if (!this.isBundle(productId)) throw new Error("This item is not a bundle");
      this.db.prepare("DELETE FROM bundle_choices WHERE slot_id IN (SELECT id FROM bundle_slots WHERE bundle_id = ?)").run(productId);
      this.db.prepare("DELETE FROM bundle_slots WHERE bundle_id = ?").run(productId);
      this.db.prepare("UPDATE products SET is_bundle = 0, updated_at = ? WHERE id = ?").run(nowIso(), productId);
    })();
  }
}
