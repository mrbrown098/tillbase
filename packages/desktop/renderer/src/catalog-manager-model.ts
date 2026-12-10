import type { CatalogCategory, SellType, Variant, VariantInput } from "../../shared/api";
import { parseMoney } from "./format";

export const sellTypeLabels: Record<SellType, string> = {
  standard: "Ready to sell (stock or ordinary item)",
  made_to_order: "Made when ordered",
  service: "Service",
};

export interface CategoryNode {
  category: CatalogCategory;
  depth: number;
  /** "Group > Subgroup" */
  path: string;
}

/** Categories as an ordered tree (parents first, children under them), with the "Group > Subgroup" label for each. */
export function categoryTree(categories: readonly CatalogCategory[]): CategoryNode[] {
  const byParent = new Map<string | null, CatalogCategory[]>();
  const ids = new Set(categories.map((c) => c.id));
  for (const c of categories) {
    const parent = c.parentId && ids.has(c.parentId) ? c.parentId : null; // an orphan is shown at the top rather than lost
    byParent.set(parent, [...(byParent.get(parent) ?? []), c]);
  }
  for (const list of byParent.values()) list.sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name));
  const out: CategoryNode[] = [];
  const walk = (parent: string | null, depth: number, prefix: string, seen: Set<string>) => {
    for (const c of byParent.get(parent) ?? []) {
      if (seen.has(c.id)) continue; // a loop in bad data must not hang the screen
      const path = prefix ? `${prefix} > ${c.name}` : c.name;
      out.push({ category: c, depth, path });
      walk(c.id, depth + 1, path, new Set([...seen, c.id]));
    }
  };
  walk(null, 0, "", new Set());
  return out;
}

/** The ids of a category and everything under it. */
export function withDescendants(categories: readonly CatalogCategory[], id: string): Set<string> {
  const out = new Set<string>([id]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const c of categories) if (c.parentId && out.has(c.parentId) && !out.has(c.id)) { out.add(c.id); grew = true; }
  }
  return out;
}

export interface ListedItem {
  id: string;
  name: string;
  sku: string | null;
  barcode: string | null;
  categoryId: string | null;
  active: boolean;
}

/** Search by name, SKU or barcode, narrow by category (with its subgroups) and hide archived items unless asked. */
export function filterManagerItems<T extends ListedItem>(
  items: readonly T[],
  categories: readonly CatalogCategory[],
  o: { query: string; categoryId: string; showArchived: boolean },
): T[] {
  const q = o.query.trim().toLowerCase();
  const inside = o.categoryId === "" ? null : o.categoryId === "none" ? "none" : withDescendants(categories, o.categoryId);
  return items.filter((p) => {
    if (!o.showArchived && !p.active) return false;
    if (inside === "none" ? p.categoryId !== null : inside && (!p.categoryId || !inside.has(p.categoryId))) return false;
    return !q || p.name.toLowerCase().includes(q) || (p.sku ?? "").toLowerCase().includes(q) || (p.barcode ?? "").toLowerCase().includes(q);
  });
}

export interface VariantDraft {
  id?: string;
  axis: string;
  value: string;
  price: string;
  cost: string;
  sku: string;
  barcode: string;
}

export const emptyDraft = (): VariantDraft => ({ axis: "Size", value: "", price: "", cost: "", sku: "", barcode: "" });

export function draftFromVariant(v: Variant): VariantDraft {
  const first = v.axes[0];
  return {
    id: v.id,
    axis: first?.axis ?? "Size",
    value: first?.value ?? v.name,
    price: (v.priceMinor / 100).toFixed(2),
    cost: v.costMinor ? (v.costMinor / 100).toFixed(2) : "",
    sku: v.sku ?? "",
    barcode: v.barcode ?? "",
  };
}

/** Turn what was typed into what the backend takes, or say what is wrong in plain words. Keeps other axes of an existing size. */
export function draftToInput(productId: string, d: VariantDraft, existing?: Variant): { input: VariantInput } | { error: string } {
  const axis = d.axis.trim();
  const value = d.value.trim();
  if (!axis) return { error: "Say what the choice is, for example Size." };
  if (!value) return { error: `Enter the ${axis.toLowerCase()}, for example Large.` };
  const price = parseMoney(d.price);
  if (price === null) return { error: "Enter the price as a number, for example 450 or 450.50." };
  const costText = d.cost.trim();
  const cost = costText === "" ? 0 : parseMoney(costText);
  if (cost === null) return { error: "Enter the cost as a number, or leave it empty." };
  const rest = existing ? existing.axes.slice(1) : [];
  return {
    input: {
      ...(d.id ? { id: d.id } : {}),
      productId,
      axes: [{ axis, value }, ...rest],
      priceMinor: price,
      costMinor: cost,
      sku: d.sku.trim() || null,
      barcode: d.barcode.trim() || null,
    },
  };
}
