import { describe, expect, it } from "vitest";
import { groupCatalogIssues, plainError, summariseCatalogResult } from "../renderer/src/catalog-csv-view";
import type { CatalogCsvResult } from "../shared/api";

const base: CatalogCsvResult = {
  dryRun: true, rowsTotal: 0, itemsCreated: 0, itemsUpdated: 0, variantsCreated: 0, variantsUpdated: 0,
  categoriesCreated: 0, stockChanged: 0, unchanged: 0, skipped: 0, failed: 0, rows: [], issues: [], nothingWritten: true, batchId: null,
};

describe("catalogue import view", () => {
  it("strips the wrapper from an error message", () => {
    expect(plainError("Error invoking remote method 'x': Error: You cannot do that")).toBe("You cannot do that");
    expect(plainError("Plain")).toBe("Plain");
  });

  it("puts row issues on their row and file issues in the notes", () => {
    const g = groupCatalogIssues({
      ...base,
      rows: [{ row: 2, item: "A", variant: null, action: "error" }],
      issues: [
        { row: 2, column: "price", severity: "error", message: "Not a number" },
        { row: 1, column: "notes", severity: "warning", message: "The column is not used" },
        { row: 0, severity: "error", message: "The file is empty" },
        { row: 9, severity: "error", message: "Beyond the rows" },
      ],
    });
    expect(g.byRow.get(2)?.[0]?.text).toBe("price: Not a number");
    expect(g.fileNotes.map((n) => n.text)).toEqual(['Heading "notes": The column is not used', "The file is empty", "Row 9: Beyond the rows"]);
  });

  it("words the import button from the preview, and counts nothing when nothing changes", () => {
    expect(summariseCatalogResult(base)).toEqual({ changes: 0, changesText: "" });
    expect(summariseCatalogResult({ ...base, itemsCreated: 1, variantsCreated: 3 })).toEqual({ changes: 4, changesText: "1 item and 3 sizes" });
    expect(summariseCatalogResult({ ...base, categoriesCreated: 2 }).changesText).toBe("2 categories");
  });
});
