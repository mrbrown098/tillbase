import type { CatalogCsvAction, CatalogCsvResult } from "../../shared/api";

/** Plain words for what the preview says will happen to a row. */
export const csvActionText: Record<CatalogCsvAction, string> = {
  create: "Will be added",
  update: "Will be updated",
  unchanged: "No change",
  skipped: "Skipped",
  error: "Problem: not imported",
};

export type RowFilter = "all" | "problems" | "warnings";

export interface Note {
  severity: "error" | "warning";
  text: string;
}

/** Strip the electron wrapper from an error message so staff read only the reason. */
export function plainError(raw: string): string {
  return raw.replace(/^Error invoking remote method '[^']*': /, "").replace(/^Error: /, "");
}

/** Split issues into those about one row and those about the file as a whole (heading row, empty file). */
export function groupCatalogIssues(result: Pick<CatalogCsvResult, "rows" | "issues">): { byRow: Map<number, Note[]>; fileNotes: Note[] } {
  const rowNumbers = new Set(result.rows.map((r) => r.row));
  const byRow = new Map<number, Note[]>();
  const fileNotes: Note[] = [];
  for (const issue of result.issues) {
    const text = issue.column
      ? issue.row === 1
        ? `Heading "${issue.column}": ${issue.message}`
        : `${issue.column}: ${issue.message}`
      : issue.message;
    const note: Note = { severity: issue.severity, text };
    if (rowNumbers.has(issue.row)) {
      const list = byRow.get(issue.row) ?? [];
      list.push(note);
      byRow.set(issue.row, list);
    } else {
      fileNotes.push(issue.row <= 1 ? note : { ...note, text: `Row ${issue.row}: ${text}` });
    }
  }
  return { byRow, fileNotes };
}

/** How many things the import would add or change, and the words for the button. */
export function summariseCatalogResult(r: CatalogCsvResult): { changes: number; changesText: string } {
  const items = r.itemsCreated + r.itemsUpdated;
  const sizes = r.variantsCreated + r.variantsUpdated;
  const changes = items + sizes + r.categoriesCreated;
  const parts: string[] = [];
  if (items > 0) parts.push(`${items} ${items === 1 ? "item" : "items"}`);
  if (sizes > 0) parts.push(`${sizes} ${sizes === 1 ? "size" : "sizes"}`);
  if (parts.length === 0 && r.categoriesCreated > 0) parts.push(`${r.categoriesCreated} ${r.categoriesCreated === 1 ? "category" : "categories"}`);
  return { changes, changesText: parts.join(" and ") };
}
