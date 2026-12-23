import type { AuditEntry } from "../../shared/api";

/** "sale.void" -> "Sale void", "ownerview.pair" -> "Owner view pair" (a plain label for an action code). */
export function actionWords(action: string): string {
  const spaced = action.replace(/^ownerview(?=\.|$)/, "phone view").replace(/[._]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").trim();
  return spaced === "" ? action : spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** The details of one entry as short lines. Values are plain text (the backend has already hidden secrets); React escapes them. */
export function detailLines(detail: AuditEntry["detail"], max = 40): string[] {
  if (!detail) return [];
  const out: string[] = [];
  const walk = (v: unknown, path: string) => {
    if (out.length >= max) return;
    if (v !== null && typeof v === "object") {
      const entries = Array.isArray(v) ? v.map((x, i) => [String(i + 1), x] as const) : Object.entries(v as Record<string, unknown>);
      if (entries.length === 0) out.push(`${path}: (empty)`);
      for (const [k, x] of entries) walk(x, path ? `${path} › ${k}` : k);
      return;
    }
    out.push(`${path}: ${v === null ? "(none)" : String(v)}`);
  };
  walk(detail, "");
  return out;
}

/** Older pages are added under the ones already shown, without repeating an entry. */
export function appendPage(shown: readonly AuditEntry[], page: readonly AuditEntry[]): AuditEntry[] {
  const seen = new Set(shown.map((e) => e.seq));
  return [...shown, ...page.filter((e) => !seen.has(e.seq))];
}

/** The people and actions that appear in what is shown, for the filter lists. */
export function filterChoices(entries: readonly AuditEntry[]): { people: { id: string; name: string }[]; actions: string[] } {
  const people = new Map<string, string>();
  const actions = new Set<string>();
  for (const e of entries) {
    if (e.userId) people.set(e.userId, e.userName ?? e.userId);
    actions.add(e.action);
  }
  return {
    people: [...people].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name)),
    actions: [...actions].sort(),
  };
}
