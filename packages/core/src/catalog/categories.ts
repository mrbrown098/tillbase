import { randomUUID } from "node:crypto";
import type { Db } from "../db.js";
import type { CatalogCategory } from "./types.js";
import { cleanName, uniqueMessage, wholeCount } from "./util.js";

interface Row { id: string; name: string; parent_id: string | null; active: number; sort: number }
const toCat = (r: Row): CatalogCategory => ({ id: r.id, name: r.name, parentId: r.parent_id, active: r.active === 1, sort: r.sort });

export interface CategoryInput {
  id?: string;
  name: string;
  parentId?: string | null;
  sort?: number;
  active?: boolean;
}

/** Nested categories. A category can be archived (hidden) and restored; nothing sold under it is touched. */
export class CategoryService {
  constructor(private readonly db: Db) {}

  list(includeInactive = false): CatalogCategory[] {
    const rows = this.db
      .prepare(`SELECT id, name, parent_id, active, sort FROM categories ${includeInactive ? "" : "WHERE active = 1"} ORDER BY sort, lower(name), rowid`)
      .all() as Row[];
    return rows.map(toCat);
  }

  get(id: string): CatalogCategory | undefined {
    const r = this.db.prepare("SELECT id, name, parent_id, active, sort FROM categories WHERE id = ?").get(id) as Row | undefined;
    return r ? toCat(r) : undefined;
  }

  /** The category and every category below it. */
  descendantIds(id: string): string[] {
    const rows = this.db
      .prepare(
        `WITH RECURSIVE t(id) AS (SELECT ? UNION ALL SELECT c.id FROM categories c JOIN t ON c.parent_id = t.id)
         SELECT id FROM t`,
      )
      .all(id) as { id: string }[];
    return rows.map((r) => r.id);
  }

  /** The category and every category above it, nearest first. */
  ancestorIds(id: string): string[] {
    const rows = this.db
      .prepare(
        `WITH RECURSIVE t(id, parent_id, depth) AS (
           SELECT id, parent_id, 0 FROM categories WHERE id = ?
           UNION ALL SELECT c.id, c.parent_id, t.depth + 1 FROM categories c JOIN t ON c.id = t.parent_id)
         SELECT id FROM t ORDER BY depth`,
      )
      .all(id) as { id: string }[];
    return rows.map((r) => r.id);
  }

  save(input: CategoryInput): CatalogCategory {
    const name = cleanName("Category name", input.name, 60);
    const sort = input.sort === undefined ? undefined : wholeCount("Sort order", input.sort, -1_000_000);
    const parentId = input.parentId ?? null;
    if (parentId !== null) {
      const parent = this.get(parentId);
      if (!parent) throw new Error("The parent category was not found");
      if (input.id && this.descendantIds(input.id).includes(parentId)) throw new Error("A category cannot be placed inside itself");
      if (this.ancestorIds(parentId).length >= 4) throw new Error("Categories can be nested at most 4 levels deep");
    }
    return this.db.transaction((): CatalogCategory => {
      const clash = this.db.prepare("SELECT id FROM categories WHERE lower(name) = lower(?)").get(name) as { id: string } | undefined;
      if (clash && clash.id !== input.id) throw new Error(`A category called "${name}" is already used`);
      try {
        if (input.id) {
          const cur = this.get(input.id);
          if (!cur) throw new Error("Category not found");
          this.db
            .prepare("UPDATE categories SET name = ?, parent_id = ?, sort = ?, active = ? WHERE id = ?")
            .run(name, parentId, sort ?? cur.sort, input.active === undefined ? (cur.active ? 1 : 0) : input.active ? 1 : 0, input.id);
          return this.get(input.id)!;
        }
        const id = randomUUID();
        this.db
          .prepare("INSERT INTO categories (id, name, parent_id, sort, active) VALUES (?, ?, ?, ?, ?)")
          .run(id, name, parentId, sort ?? 0, input.active === false ? 0 : 1);
        return this.get(id)!;
      } catch (e) {
        throw uniqueMessage(e, `A category called "${name}"`);
      }
    })();
  }

  setActive(id: string, active: boolean): CatalogCategory {
    if (!this.get(id)) throw new Error("Category not found");
    this.db.prepare("UPDATE categories SET active = ? WHERE id = ?").run(active ? 1 : 0, id);
    return this.get(id)!;
  }
}
