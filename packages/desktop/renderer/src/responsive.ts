/**
 * Gives every table cell the name of its column (data-label), so that under 600px, when a table is shown
 * as one card per row, each value still says what it is. Cells that already have a label are left alone,
 * and cells spanning several columns are skipped.
 */
export function labelTableCells(table: HTMLTableElement): void {
  const heads = Array.from(table.querySelectorAll<HTMLTableCellElement>("thead th")).map((th) => th.textContent?.trim() ?? "");
  if (heads.length === 0) return;
  for (const row of Array.from(table.querySelectorAll<HTMLTableRowElement>("tbody tr"))) {
    let col = 0;
    for (const cell of Array.from(row.cells)) {
      const name = heads[col] ?? "";
      if (cell.colSpan === 1 && name !== "" && !cell.hasAttribute("data-label")) cell.setAttribute("data-label", name);
      col += cell.colSpan;
    }
  }
}

/** Keeps all tables in the page labelled as screens change. Returns a function that stops it. */
export function watchTables(root: HTMLElement = document.body): () => void {
  const run = () => root.querySelectorAll<HTMLTableElement>("table.table").forEach(labelTableCells);
  let pending = 0;
  const observer = new MutationObserver(() => {
    if (pending) return;
    pending = window.requestAnimationFrame(() => {
      pending = 0;
      run();
    });
  });
  observer.observe(root, { childList: true, subtree: true });
  run();
  return () => {
    observer.disconnect();
    if (pending) window.cancelAnimationFrame(pending);
  };
}
