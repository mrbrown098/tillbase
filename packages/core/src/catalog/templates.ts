import { randomUUID } from "node:crypto";
import type { Db } from "../db.js";
import { SELL_TYPES, type ItemTemplate, type SellType } from "./types.js";
import { cleanName, nowIso, parseJson, uniqueMessage } from "./util.js";

interface Row { id: string; name: string; sell_type: SellType; axes_json: string; option_group_ids_json: string; attributes_json: string; active: number }
const toTemplate = (r: Row): ItemTemplate => ({
  id: r.id, name: r.name, sellType: r.sell_type, axes: parseJson<string[]>(r.axes_json, []), optionGroupIds: parseJson<string[]>(r.option_group_ids_json, []),
  attributes: parseJson<Record<string, string>>(r.attributes_json, {}), active: r.active === 1,
});

export interface ItemTemplateInput {
  id?: string;
  name: string;
  sellType?: SellType;
  axes?: string[];
  optionGroupIds?: string[];
  attributes?: Record<string, string>;
  active?: boolean;
}

/** Reusable starting points for new items. A template never changes an item after it was made from it. */
export class TemplateService {
  constructor(private readonly db: Db) {}

  list(includeInactive = false): ItemTemplate[] {
    return (this.db.prepare(`SELECT id, name, sell_type, axes_json, option_group_ids_json, attributes_json, active FROM item_templates ${includeInactive ? "" : "WHERE active = 1"} ORDER BY lower(name)`).all() as Row[]).map(toTemplate);
  }

  get(id: string): ItemTemplate | undefined {
    const r = this.db.prepare("SELECT id, name, sell_type, axes_json, option_group_ids_json, attributes_json, active FROM item_templates WHERE id = ?").get(id) as Row | undefined;
    return r ? toTemplate(r) : undefined;
  }

  save(input: ItemTemplateInput): ItemTemplate {
    const name = cleanName("Template name", input.name, 60);
    const sellType = input.sellType ?? "standard";
    if (!SELL_TYPES.includes(sellType)) throw new Error("Unknown way of selling");
    const axes = (input.axes ?? []).map((a) => cleanName("Axis name", a, 40));
    if (new Set(axes.map((a) => a.toLowerCase())).size !== axes.length) throw new Error("An axis name is listed twice");
    if (axes.length > 6) throw new Error("A template can have at most 6 axes");
    const groups = [...new Set(input.optionGroupIds ?? [])];
    for (const g of groups) if (!this.db.prepare("SELECT 1 FROM option_groups WHERE id = ?").get(g)) throw new Error("An option group was not found");
    const attributes = input.attributes ?? {};
    if (Object.keys(attributes).length > 30) throw new Error("A template can have at most 30 attributes");
    const now = nowIso();
    try {
      if (input.id) {
        const cur = this.get(input.id);
        if (!cur) throw new Error("Template not found");
        this.db
          .prepare("UPDATE item_templates SET name=?, sell_type=?, axes_json=?, option_group_ids_json=?, attributes_json=?, active=?, updated_at=? WHERE id=?")
          .run(name, sellType, JSON.stringify(axes), JSON.stringify(groups), JSON.stringify(attributes), input.active === undefined ? (cur.active ? 1 : 0) : input.active ? 1 : 0, now, input.id);
        return this.get(input.id)!;
      }
      const id = randomUUID();
      this.db
        .prepare("INSERT INTO item_templates (id, name, sell_type, axes_json, option_group_ids_json, attributes_json, active, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)")
        .run(id, name, sellType, JSON.stringify(axes), JSON.stringify(groups), JSON.stringify(attributes), input.active === false ? 0 : 1, now, now);
      return this.get(id)!;
    } catch (e) {
      throw uniqueMessage(e, `A template called "${name}"`);
    }
  }

  setActive(id: string, active: boolean): ItemTemplate {
    if (!this.get(id)) throw new Error("Template not found");
    this.db.prepare("UPDATE item_templates SET active = ?, updated_at = ? WHERE id = ?").run(active ? 1 : 0, nowIso(), id);
    return this.get(id)!;
  }
}
