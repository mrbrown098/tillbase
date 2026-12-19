// Load a customer's own menu (a catalogue CSV) into a shop database, from a file that lives OUTSIDE this repository.
// A customer's real products, names and prices are theirs: they never belong in the repository, in a test or in a screenshot.
//
//   npm run build -w @tillbase/core
//   node scripts/import-private-menu.mjs --db <file> --csv ~/ShopData/menu.csv            preview only (writes nothing)
//   node scripts/import-private-menu.mjs --db <file> --csv ~/ShopData/menu.csv --apply    import for real
//
// Rules this script enforces:
//   * The CSV must not be inside this repository (the folder that holds .git). It refuses, even with --apply.
//   * The preview runs the same code as the import and rolls back. --apply refuses when the preview has any error row.
//   * Close the Tillbase app before running it against the app's own database file.
// Exit codes: 0 ok, 1 refused or stopped (nothing written), 2 the preview found errors (nothing written).
// A real import can be undone in the app (Items, Import, Undo last import) because it is recorded like any other import.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, relative, resolve, isAbsolute } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** True when `file` is inside `dir` (after resolving links). */
export function isInside(file, dir) {
  const rel = relative(realpathSync(dir), realpathSync(file));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** The repository root above `from` (the folder holding .git), or null. */
export function repoRootOf(from) {
  let d = realpathSync(from);
  for (;;) {
    if (existsSync(resolve(d, ".git"))) return d;
    const up = dirname(d);
    if (up === d) return null;
    d = up;
  }
}

/** Preview, then (with apply) import. Returns { code, preview, result, lines }. Never prints the file's contents. */
export function importPrivateMenu(core, o) {
  const { openDatabase, CatalogCsvService } = core;
  const lines = [];
  if (!o.csv || !existsSync(o.csv)) throw new Error(`The CSV file was not found: ${o.csv ?? "(none given)"}`);
  for (const dir of o.guardDirs ?? []) {
    if (dir && isInside(o.csv, dir)) throw new Error(`Refusing: ${o.csv} is inside the repository (${dir}). A customer's menu must stay outside it, so it cannot be committed by mistake. Move the file (for example to a ShopData folder in your home folder) and run again.`);
  }
  const text = readFileSync(o.csv, "utf8");
  const db = openDatabase(o.db);
  try {
    const csv = new CatalogCsvService(db);
    const preview = csv.importCsv(text, { dryRun: true });
    const errors = preview.issues.filter((i) => i.severity === "error");
    lines.push(`Preview: ${preview.rowsTotal} rows; would create ${preview.itemsCreated} items and ${preview.variantsCreated} variants, update ${preview.itemsUpdated} items, ${preview.categoriesCreated} new categories; ${preview.unchanged} unchanged, ${preview.skipped} skipped, ${preview.failed} with errors.`);
    for (const i of preview.issues.slice(0, 20)) lines.push(`  ${i.severity.toUpperCase()} row ${i.row}${i.column ? ` (${i.column})` : ""}: ${i.message}`);
    if (preview.issues.length > 20) lines.push(`  ... and ${preview.issues.length - 20} more`);
    if (preview.failed > 0 || errors.length > 0) { lines.push("Nothing was written. Fix the rows above in your file and run again."); return { code: 2, preview, result: null, lines }; }
    if (!o.apply) { lines.push("Nothing was written (preview only). Add --apply to import."); return { code: 0, preview, result: null, lines }; }
    const result = csv.importCsv(text, { fileName: "private menu" });
    if (result.failed > 0 || result.nothingWritten) { lines.push("The import was refused and nothing was written."); return { code: 2, preview, result, lines }; }
    lines.push(`Imported: ${result.itemsCreated} items and ${result.variantsCreated} variants created, ${result.itemsUpdated} items updated.`);
    return { code: 0, preview, result, lines };
  } finally {
    db.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const val = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
  const root = resolve(fileURLToPath(import.meta.url), "..", "..");
  try {
    const db = val("--db") ?? process.env.TILLBASE_DB;
    const csv = val("--csv");
    if (!db || !csv) throw new Error("Usage: node scripts/import-private-menu.mjs --db <file> --csv <file outside the repository> [--apply]");
    const core = await import(pathToFileURL(resolve(root, "packages/core/dist/index.js")).href);
    const cwdRepo = repoRootOf(process.cwd());
    const r = importPrivateMenu(core, { db: resolve(db), csv: resolve(csv), apply: args.includes("--apply"), guardDirs: [root, cwdRepo] });
    for (const l of r.lines) console.log(l);
    process.exit(r.code);
  } catch (e) {
    console.error(`Stopped: ${e.message}`);
    process.exit(1);
  }
}
