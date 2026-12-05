import { randomUUID } from "node:crypto";
import type { Db } from "../db.js";
import { CategoryService } from "./categories.js";
import type { OptionGroup, OptionValue } from "./types.js";
import { cleanName, nowIso, uniqueMessage, wholeCount, wholeMoney } from "./util.js";

interface GroupRow { id: string; name: string; mode: "single" | "multiple"; required: number; min_select: number; max_select: number | null; sort: number; active: number }
interface ValueRow { id: string; group_id: string; name: string; price_delta_minor: number; sort: number; active: number; available: number }

const toValue = (r: ValueRow): OptionValue => ({
  id: r.id, groupId: r.group_id, name: r.name, priceDeltaMinor: r.price_delta_minor, sort: r.sort, active: r.active === 1, available: r.available === 1,
});

export interface OptionValueInput {
  id?: string;
  name: string;
  priceDeltaMinor?: number;
  sort?: number;
  active?: boolean;
  available?: boolean;
}

export interface OptionGroupInput {
  id?: string;
  name: string;
  mode: "single" | "multiple";
  required?: boolean;
  minSelect?: number;
  maxSelect?: number | null;
  sort?: number;
  active?: boolean;
  /** Values to add or change. Values not listed are left as they are (archive one with `active: false`). */
  values?: OptionValueInput[];
}

/** Option groups (size, extras...) with their values, and which items and categories ask them. */
export class OptionService {
  private readonly categories: CategoryService;
  constructor(private readonly db: Db) {
    this.categories = new CategoryService(db);
  }

  list(includeInactive = false): OptionGroup[] {
    const groups = this.db
      .prepare(`SELECT id, name, mode, required, min_select, max_select, sort, active FROM option_groups ${includeInactive ? "" : "WHERE active = 1"} ORDER BY sort, lower(name), rowid`)
      .all() as GroupRow[];
    return groups.map((g) => this.build(g, includeInactive));
  }

  get(id: string, includeInactive = true): OptionGroup | undefined {
    const g = this.db.prepare("SELECT id, name, mode, required, min_select, max_select, sort, active FROM option_groups WHERE id = ?").get(id) as GroupRow | undefined;
    return g ? this.build(g, includeInactive) : undefined;
  }

  private build(g: GroupRow, includeInactive: boolean): OptionGroup {
    const values = this.db
      .prepare(`SELECT id, group_id, name, price_delta_minor, sort, active, available FROM option_values WHERE group_id = ? ${includeInactive ? "" : "AND active = 1"} ORDER BY sort, lower(name), rowid`)
      .all(g.id) as ValueRow[];
    return {
      id: g.id, name: g.name, mode: g.mode, required: g.required === 1, minSelect: g.min_select, maxSelect: g.max_select,
      sort: g.sort, active: g.active === 1, values: values.map(toValue),
    };
  }

  /** Add or change a group and the values listed with it, all together or not at all. */
  save(input: OptionGroupInput): OptionGroup {
    const name = cleanName("Group name", input.name, 60);
    if (input.mode !== "single" && input.mode !== "multiple") throw new Error("Choose whether people pick one value or several");
    const required = input.required === true;
    let min = input.minSelect === undefined ? (required ? 1 : 0) : wholeCount("Minimum choices", input.minSelect, 0);
    let max: number | null;
    if (input.mode === "single") {
      max = 1;
      if (min > 1) throw new Error("A pick-one group cannot need more than one choice");
    } else {
      max = input.maxSelect === undefined || input.maxSelect === null ? null : wholeCount("Maximum choices", input.maxSelect, 1);
    }
    if (required && min < 1) min = 1;
    if (!required && min > 0) throw new Error("A group that needs choices must be marked required");
    if (max !== null && max < min) throw new Error("The maximum number of choices cannot be less than the minimum");
    const sort = input.sort === undefined ? undefined : wholeCount("Sort order", input.sort, -1_000_000);
    const values = input.values ?? [];

    return this.db.transaction((): OptionGroup => {
      const now = nowIso();
      let id = input.id;
      try {
        if (id) {
          const cur = this.get(id);
          if (!cur) throw new Error("Option group not found");
          this.db
            .prepare("UPDATE option_groups SET name=?, mode=?, required=?, min_select=?, max_select=?, sort=?, active=?, updated_at=? WHERE id=?")
            .run(name, input.mode, required ? 1 : 0, min, max, sort ?? cur.sort, input.active === undefined ? (cur.active ? 1 : 0) : input.active ? 1 : 0, now, id);
        } else {
          id = randomUUID();
          this.db
            .prepare("INSERT INTO option_groups (id, name, mode, required, min_select, max_select, sort, active, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)")
            .run(id, name, input.mode, required ? 1 : 0, min, max, sort ?? 0, input.active === false ? 0 : 1, now, now);
        }
      } catch (e) {
        throw uniqueMessage(e, `An option group called "${name}"`);
      }
      for (const v of values) this.saveValue(id, v, now);
      const group = this.get(id)!;
      const activeValues = group.values.filter((v) => v.active).length;
      if (group.required && group.active && activeValues < group.minSelect) {
        throw new Error(`"${name}" needs at least ${group.minSelect} choice${group.minSelect === 1 ? "" : "s"} to pick from`);
      }
      return group;
    })();
  }

  private saveValue(groupId: string, v: OptionValueInput, now: string): void {
    const name = cleanName("Choice name", v.name, 60);
    const delta = v.priceDeltaMinor === undefined ? undefined : wholeMoney("Price change", v.priceDeltaMinor, true);
    const sort = v.sort === undefined ? undefined : wholeCount("Sort order", v.sort, -1_000_000);
    try {
      if (v.id) {
        const cur = this.db.prepare("SELECT id, group_id, name, price_delta_minor, sort, active, available FROM option_values WHERE id = ? AND group_id = ?").get(v.id, groupId) as ValueRow | undefined;
        if (!cur) throw new Error("That choice does not belong to this group");
        this.db
          .prepare("UPDATE option_values SET name=?, price_delta_minor=?, sort=?, active=?, available=?, updated_at=? WHERE id=?")
          .run(name, delta ?? cur.price_delta_minor, sort ?? cur.sort, v.active === undefined ? cur.active : v.active ? 1 : 0, v.available === undefined ? cur.available : v.available ? 1 : 0, now, v.id);
      } else {
        this.db
          .prepare("INSERT INTO option_values (id, group_id, name, price_delta_minor, sort, active, available, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)")
          .run(randomUUID(), groupId, name, delta ?? 0, sort ?? 0, v.active === false ? 0 : 1, v.available === false ? 0 : 1, now, now);
      }
    } catch (e) {
      throw uniqueMessage(e, `A choice called "${name}" in this group`);
    }
  }

  setActive(id: string, active: boolean): OptionGroup {
    if (!this.get(id)) throw new Error("Option group not found");
    this.db.prepare("UPDATE option_groups SET active = ?, updated_at = ? WHERE id = ?").run(active ? 1 : 0, nowIso(), id);
    return this.get(id)!;
  }

  /** Replace the groups an item asks directly. Order follows the list. */
  setItemGroups(productId: string, groupIds: string[]): void {
    if (!this.db.prepare("SELECT 1 FROM products WHERE id = ? AND kind = 'product'").get(productId)) throw new Error("Item not found");
    this.replaceLinks("item_option_groups", "product_id", productId, groupIds);
  }

  /** Replace the groups every item in a category asks (also for the categories below it). */
  setCategoryGroups(categoryId: string, groupIds: string[]): void {
    if (!this.categories.get(categoryId)) throw new Error("Category not found");
    this.replaceLinks("category_option_groups", "category_id", categoryId, groupIds);
  }

  private replaceLinks(table: string, col: string, ownerId: string, groupIds: string[]): void {
    const ids = [...new Set(groupIds)];
    if (ids.length !== groupIds.length) throw new Error("The same option group was listed twice");
    this.db.transaction(() => {
      for (const g of ids) if (!this.db.prepare("SELECT 1 FROM option_groups WHERE id = ?").get(g)) throw new Error("An option group was not found");
      this.db.prepare(`DELETE FROM ${table} WHERE ${col} = ?`).run(ownerId);
      const ins = this.db.prepare(`INSERT INTO ${table} (${col}, group_id, sort) VALUES (?, ?, ?)`);
      ids.forEach((g, i) => ins.run(ownerId, g, i));
    })();
  }

  directGroupIds(productId: string): string[] {
    return (this.db.prepare("SELECT group_id AS id FROM item_option_groups WHERE product_id = ? ORDER BY sort, rowid").all(productId) as { id: string }[]).map((r) => r.id);
  }

  categoryGroupIds(categoryId: string): string[] {
    return (this.db.prepare("SELECT group_id AS id FROM category_option_groups WHERE category_id = ? ORDER BY sort, rowid").all(categoryId) as { id: string }[]).map((r) => r.id);
  }

  /**
   * The groups that apply to an item: its own first, then those of its category and the categories above it.
   * A group listed twice appears once. Archived groups are left out.
   */
  effectiveGroups(productId: string, withInactiveValues = false): OptionGroup[] {
    const p = this.db.prepare("SELECT category_id FROM products WHERE id = ?").get(productId) as { category_id: string | null } | undefined;
    if (!p) throw new Error("Item not found");
    const ids = [...this.directGroupIds(productId)];
    if (p.category_id) for (const c of this.categories.ancestorIds(p.category_id)) ids.push(...this.categoryGroupIds(c));
    const seen = new Set<string>();
    const out: OptionGroup[] = [];
    for (const id of ids) {
      if (seen.has(id)) continue;
      seen.add(id);
      const g = this.get(id, withInactiveValues);
      if (g && g.active) out.push(g);
    }
    return out;
  }
}
