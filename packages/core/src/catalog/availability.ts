import { randomUUID } from "node:crypto";
import type { Db } from "../db.js";
import { localDate } from "../dates.js";
import { nowIso } from "./util.js";

/**
 * When an item or variant can be sold. Three things switch it off, checked in this order by `unavailableReason`:
 * 1. the sold-out switch (`available = 0`), which stays until someone turns it back on;
 * 2. "sold out today" (`sold_out_on` is today's local date), which ends by itself at midnight shop time;
 * 3. a schedule: an item with one or more rules can only be sold inside one of them (an item with no rules is always on).
 * Times are the shop's local time (the machine's time zone). A rule may cross midnight (22:00-02:00).
 */
export interface AvailabilityRule {
  id: string;
  /** 0 = Sunday ... 6 = Saturday. */
  days: number[];
  /** "HH:MM", 24 hour. */
  start: string;
  /** "HH:MM", 24 hour. "24:00" means midnight at the end of the day. */
  end: string;
}
export interface AvailabilityRuleInput { days: number[]; start: string; end: string }
export interface AvailabilityTarget { productId: string; variantId?: string | null }

interface RuleRow { id: string; product_id: string; variant_id: string | null; weekdays: number; start_min: number; end_min: number }
export interface RawRule { weekdays: number; start: number; end: number }

const DAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const hhmm = (m: number): string => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

function parseTime(label: string, s: unknown, allow24: boolean): number {
  const m = typeof s === "string" ? /^(\d{1,2}):(\d{2})$/.exec(s.trim()) : null;
  const h = m ? Number(m[1]) : NaN;
  const min = m ? Number(m[2]) : NaN;
  if (!m || min > 59 || h > 24 || (h === 24 && (min !== 0 || !allow24))) throw new Error(`${label} must be a time like 09:30`);
  return h * 60 + min;
}

/** Whether the moment falls inside any rule. A window that crosses midnight also covers the early hours of the next day. */
export function insideRules(rules: RawRule[], at: Date): boolean {
  const day = at.getDay();
  const minute = at.getHours() * 60 + at.getMinutes();
  const prev = (day + 6) % 7;
  return rules.some((r) => {
    const on = (d: number) => (r.weekdays & (1 << d)) !== 0;
    if (r.start < r.end) return on(day) && minute >= r.start && minute < r.end;
    return (on(day) && minute >= r.start) || (on(prev) && minute < r.end);
  });
}

export function describeRules(rules: RawRule[]): string {
  return rules
    .map((r) => {
      const days = DAY.filter((_, d) => (r.weekdays & (1 << d)) !== 0);
      const label = days.length === 7 ? "every day" : days.join(", ");
      return `${label} ${hhmm(r.start)}-${hhmm(r.end)}`;
    })
    .join("; ");
}

/** Why something cannot be sold at `at`, in words for a cashier, or null when it can. */
export function unavailableReason(state: { available: boolean; soldOutOn: string | null; rules: RawRule[] }, at: Date): string | null {
  if (!state.available) return "is sold out";
  if (state.soldOutOn !== null && state.soldOutOn === localDate(at)) return "is sold out for today";
  if (state.rules.length > 0 && !insideRules(state.rules, at)) return `is only sold ${describeRules(state.rules)}`;
  return null;
}

export class AvailabilityService {
  constructor(private readonly db: Db) {}

  private rows(productId: string): RuleRow[] {
    return this.db.prepare("SELECT id, product_id, variant_id, weekdays, start_min, end_min FROM availability_rules WHERE product_id = ? ORDER BY rowid").all(productId) as RuleRow[];
  }
  private toRule(r: RuleRow): AvailabilityRule {
    return { id: r.id, days: [0, 1, 2, 3, 4, 5, 6].filter((d) => (r.weekdays & (1 << d)) !== 0), start: hhmm(r.start_min), end: hhmm(r.end_min) };
  }

  /** The schedules of an item and of each of its variants. An empty list means "always". */
  get(productId: string, at: Date = new Date()): { item: AvailabilityRule[]; variants: Record<string, AvailabilityRule[]>; soldOutToday: boolean; variantsSoldOutToday: string[] } {
    const rows = this.rows(productId);
    const today = localDate(at);
    const p = this.db.prepare("SELECT sold_out_on FROM products WHERE id = ? AND kind = 'product'").get(productId) as { sold_out_on: string | null } | undefined;
    if (!p) throw new Error("Item not found");
    const variants: Record<string, AvailabilityRule[]> = {};
    for (const r of rows) if (r.variant_id) (variants[r.variant_id] ??= []).push(this.toRule(r));
    const vs = this.db.prepare("SELECT id FROM variants WHERE product_id = ? AND sold_out_on = ?").all(productId, today) as { id: string }[];
    return { item: rows.filter((r) => !r.variant_id).map((r) => this.toRule(r)), variants, soldOutToday: p.sold_out_on === today, variantsSoldOutToday: vs.map((v) => v.id) };
  }

  /** Replace the schedule of an item (variantId null) or one variant. An empty list removes it: always on. */
  setRules(productId: string, variantId: string | null, input: AvailabilityRuleInput[]): AvailabilityRule[] {
    if (!Array.isArray(input) || input.length > 14) throw new Error("A schedule can have at most 14 time windows");
    return this.db.transaction(() => {
      if (!this.db.prepare("SELECT 1 FROM products WHERE id = ? AND kind = 'product'").get(productId)) throw new Error("Item not found");
      if (variantId && !this.db.prepare("SELECT 1 FROM variants WHERE id = ? AND product_id = ?").get(variantId, productId)) throw new Error("That version does not belong to this item");
      const prepared = input.map((r) => {
        if (!Array.isArray(r.days) || r.days.length === 0 || r.days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) throw new Error("Choose at least one day (0 = Sunday to 6 = Saturday)");
        const start = parseTime("Start time", r.start, false);
        const end = parseTime("End time", r.end, true);
        if (start === end) throw new Error("A time window cannot start and end at the same time");
        return { id: randomUUID(), weekdays: [...new Set(r.days)].reduce((m, d) => m | (1 << d), 0), start, end };
      });
      this.db.prepare("DELETE FROM availability_rules WHERE product_id = ? AND variant_id IS ?").run(productId, variantId);
      const ins = this.db.prepare("INSERT INTO availability_rules (id, product_id, variant_id, weekdays, start_min, end_min) VALUES (?,?,?,?,?,?)");
      for (const r of prepared) ins.run(r.id, productId, variantId, r.weekdays, r.start, r.end);
      return this.get(productId)[variantId ? "variants" : "item"] as never as AvailabilityRule[];
    })();
  }

  /**
   * Bulk "sold out" for the counter, all or nothing. `scope: "today"` ends by itself at midnight shop time;
   * `"until_restocked"` flips the sold-out switch, which stays until someone turns it back on.
   * Returns how many items or variants changed.
   */
  setSoldOut(targets: AvailabilityTarget[], soldOut: boolean, scope: "today" | "until_restocked" = "today", at: Date = new Date()): { changed: number; names: string[] } {
    if (!Array.isArray(targets) || targets.length === 0) throw new Error("Choose at least one item");
    if (targets.length > 500) throw new Error("Too many items at once (at most 500)");
    return this.db.transaction(() => {
      const today = localDate(at);
      const names: string[] = [];
      let changed = 0;
      for (const t of targets) {
        const p = this.db.prepare("SELECT id, name FROM products WHERE id = ? AND kind = 'product' AND is_system = 0").get(t.productId) as { id: string; name: string } | undefined;
        if (!p) throw new Error("Item not found");
        let label = p.name;
        if (t.variantId) {
          const v = this.db.prepare("SELECT name FROM variants WHERE id = ? AND product_id = ?").get(t.variantId, p.id) as { name: string } | undefined;
          if (!v) throw new Error(`That version does not belong to ${p.name}`);
          label = `${p.name} (${v.name})`;
        }
        const table = t.variantId ? "variants" : "products";
        const id = t.variantId ?? p.id;
        const res = scope === "today"
          ? this.db.prepare(`UPDATE ${table} SET sold_out_on = ?, updated_at = ? WHERE id = ? AND sold_out_on IS NOT ?`).run(soldOut ? today : null, nowIso(), id, soldOut ? today : null)
          : this.db.prepare(`UPDATE ${table} SET available = ?, updated_at = ? WHERE id = ? AND available <> ?`).run(soldOut ? 0 : 1, nowIso(), id, soldOut ? 0 : 1);
        if (res.changes > 0) { changed++; names.push(label); }
      }
      return { changed, names };
    })();
  }

  /** Every rule in the shop, grouped for the POS catalogue: one query. */
  allRules(): { item: Map<string, RawRule[]>; variant: Map<string, RawRule[]> } {
    const item = new Map<string, RawRule[]>();
    const variant = new Map<string, RawRule[]>();
    for (const r of this.db.prepare("SELECT product_id, variant_id, weekdays, start_min, end_min FROM availability_rules").all() as RuleRow[]) {
      const m = r.variant_id ? variant : item;
      const key = r.variant_id ?? r.product_id;
      m.set(key, [...(m.get(key) ?? []), { weekdays: r.weekdays, start: r.start_min, end: r.end_min }]);
    }
    return { item, variant };
  }
}

/** Rules for one item and its variants, for the quote. */
export function rulesFor(db: Db, productId: string): { item: RawRule[]; variant: Map<string, RawRule[]> } {
  const item: RawRule[] = [];
  const variant = new Map<string, RawRule[]>();
  for (const r of db.prepare("SELECT variant_id, weekdays, start_min, end_min FROM availability_rules WHERE product_id = ?").all(productId) as RuleRow[]) {
    const raw = { weekdays: r.weekdays, start: r.start_min, end: r.end_min };
    if (r.variant_id) variant.set(r.variant_id, [...(variant.get(r.variant_id) ?? []), raw]);
    else item.push(raw);
  }
  return { item, variant };
}
