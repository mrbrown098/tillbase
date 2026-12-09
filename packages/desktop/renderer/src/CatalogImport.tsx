import { useCallback, useEffect, useMemo, useState } from "react";
import type { CatalogCsvChoices, CatalogCsvResult, CatalogImportBatch, CatalogUndoResult, ProductCsvFile } from "../../shared/api";
import { api } from "./api";
import { useApp } from "./context";
import { formatDateTime } from "./format";
import { Modal } from "./Modal";
import { csvActionText, groupCatalogIssues, plainError, summariseCatalogResult, type RowFilter } from "./catalog-csv-view";

type Step = "start" | "preview" | "done";

/** The most rows drawn at once, so a very long file does not freeze the screen. */
const rowLimit = 300;

function today(): string {
  const d = new Date();
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

/**
 * Bring the whole catalogue (categories, items, sizes) in from a spreadsheet, or save it out to one.
 * Flow: choose a file, read the preview, confirm, read the result. The last import can be undone.
 * The screen shows what the backend preview says; it never works anything out itself.
 */
export function CatalogImport({ onClose, onChanged }: { onClose: () => void; onChanged: () => void }) {
  const { toast, can } = useApp();
  const allowed = can("products.manage");
  const [step, setStep] = useState<Step>("start");
  const [file, setFile] = useState<ProductCsvFile | null>(null);
  const [choices, setChoices] = useState<Required<CatalogCsvChoices>>({ updateExisting: true, skipBadRows: false });
  const [result, setResult] = useState<CatalogCsvResult | null>(null);
  const [filter, setFilter] = useState<RowFilter>("all");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const [last, setLast] = useState<CatalogImportBatch | null>(null);
  const [confirmUndo, setConfirmUndo] = useState(false);
  const [undone, setUndone] = useState<CatalogUndoResult | null>(null);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (e) {
      setError(plainError((e as Error).message));
    } finally {
      setBusy(false);
    }
  };

  const loadLast = useCallback(async () => {
    try {
      setLast(await api.lastCatalogImport());
    } catch {
      setLast(null);
    }
  }, []);
  useEffect(() => {
    void loadLast();
  }, [loadLast]);

  const preview = async (f: ProductCsvFile, c: Required<CatalogCsvChoices>) => {
    const r = await api.previewCatalogCsv(f.text, c);
    setResult(r);
    setFilter(r.failed > 0 ? "problems" : "all");
    setStep("preview");
  };

  const choose = () =>
    run(async () => {
      setSaved("");
      setUndone(null);
      const f = await api.chooseProductCsv();
      if (!f) return;
      setFile(f);
      await preview(f, choices);
    });

  /** A changed choice shows a fresh preview, so what you see is what will happen. */
  const change = (patch: Partial<Required<CatalogCsvChoices>>) => {
    const next = { ...choices, ...patch };
    setChoices(next);
    if (file) void run(() => preview(file, next));
  };

  const confirm = () =>
    run(async () => {
      if (!file) return;
      const r = await api.importCatalogCsv(file.text, choices, file.name);
      setResult(r);
      setStep("done");
      if (!r.nothingWritten) {
        onChanged();
        toast("Your catalogue has been updated");
        await loadLast();
      }
    });

  const save = (suggested: string, getText: () => Promise<string>, doneMessage: string) =>
    run(async () => {
      setSaved("");
      const path = await api.saveCsvFile(suggested, await getText());
      if (path) setSaved(`${doneMessage} ${path}`);
    });

  const undo = () =>
    run(async () => {
      setConfirmUndo(false);
      const r = await api.undoCatalogImport();
      setUndone(r);
      onChanged();
      toast("The last import was undone");
      await loadLast();
    });

  const startOver = () => {
    setStep("start");
    setFile(null);
    setResult(null);
    setError("");
    setSaved("");
    setUndone(null);
  };

  if (!allowed) {
    return (
      <Modal title="Import or export the catalogue" onClose={onClose}>
        <p role="alert">You do not have permission to change the catalogue. Ask the owner or a manager.</p>
        <div className="modal-actions">
          <button className="btn" onClick={onClose}>
            Close
          </button>
        </div>
      </Modal>
    );
  }

  const canUndo = last && !last.undoneAt;

  return (
    <Modal title="Import or export the catalogue" onClose={onClose} wide>
      <div className="csv-screen" data-screen="catalog-import">
        {step === "start" && (
          <>
            <p>
              Bring categories, items and sizes in from a spreadsheet, or save a copy of them. You will see exactly what will
              change before anything is saved, and the last import can be undone.
            </p>
            <p className="muted small">
              One row per sellable thing: an item with sizes has one row for each size. Stock counts, recipes and option groups
              are not in this file.
            </p>
            <div className="csv-actions">
              <button className="btn btn-primary" onClick={() => void choose()} disabled={busy}>
                Choose a file to import…
              </button>
              <button
                className="btn"
                disabled={busy}
                onClick={() => void save("tillbase-catalogue-template.csv", () => api.catalogCsvTemplate(), "Template saved to")}
              >
                Download template
              </button>
              <button
                className="btn"
                disabled={busy}
                onClick={() => void save(`tillbase-catalogue-${today()}.csv`, () => api.exportCatalogCsv(), "Your catalogue was saved to")}
              >
                Export my catalogue
              </button>
            </div>
            {saved && (
              <p className="csv-ok" role="status">
                {saved}
              </p>
            )}

            <section className="csv-last" aria-label="Last import">
              <h3>Last import</h3>
              {!last && <p className="muted small">Nothing has been imported yet.</p>}
              {last && (
                <>
                  <p>
                    <strong>{last.fileName ?? "A file"}</strong> · {formatDateTime(last.createdAt)}
                    {last.userName ? ` · ${last.userName}` : ""}
                  </p>
                  <p className="muted small">
                    {last.created} added · {last.updated} updated · {last.skipped} skipped
                    {last.backupName ? ` · backup ${last.backupName}` : ""}
                  </p>
                  {last.undoneAt && <p className="muted small">This import was undone on {formatDateTime(last.undoneAt)}.</p>}
                  {canUndo && !confirmUndo && (
                    <button className="btn" onClick={() => setConfirmUndo(true)} disabled={busy}>
                      Undo last import
                    </button>
                  )}
                  {canUndo && confirmUndo && (
                    <div className="csv-confirm" role="group" aria-label="Confirm undo">
                      <p>
                        Put the catalogue back as it was before this import? Items, sizes and categories it added are removed, and
                        what it changed goes back. If anything was sold or edited since, undo is refused and nothing changes.
                      </p>
                      <button className="btn btn-danger" onClick={() => void undo()} disabled={busy}>
                        Yes, undo it
                      </button>{" "}
                      <button className="btn" onClick={() => setConfirmUndo(false)} disabled={busy}>
                        Keep it
                      </button>
                    </div>
                  )}
                </>
              )}
              {undone && (
                <p className="csv-ok" role="status">
                  Undone. {undone.removed} removed, {undone.restored} put back
                  {undone.kept > 0 ? `, ${undone.kept} ${undone.kept === 1 ? "category" : "categories"} kept because ${undone.kept === 1 ? "it is" : "they are"} in use` : ""}.
                </p>
              )}
            </section>
          </>
        )}

        {step === "preview" && result && file && (
          <Preview
            result={result}
            file={file}
            choices={choices}
            filter={filter}
            setFilter={setFilter}
            busy={busy}
            change={change}
            choose={() => void choose()}
          />
        )}

        {step === "done" && result && <Done result={result} />}

        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}

        <div className="modal-actions">
          {step === "start" && (
            <button className="btn" onClick={onClose}>
              Close
            </button>
          )}
          {step === "preview" && result && (
            <>
              <button className="btn" onClick={onClose} disabled={busy}>
                Cancel
              </button>
              <button
                className="btn btn-primary"
                onClick={() => void confirm()}
                disabled={busy || summariseCatalogResult(result).changes === 0 || (result.failed > 0 && !choices.skipBadRows)}
              >
                {summariseCatalogResult(result).changes === 0
                  ? "Nothing to import"
                  : `Import ${summariseCatalogResult(result).changesText}`}
              </button>
            </>
          )}
          {step === "done" && (
            <>
              <button className="btn" onClick={startOver}>
                Back
              </button>
              <button className="btn btn-primary" onClick={onClose}>
                Close
              </button>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}

function Stat({ label, value, bad }: { label: string; value: number; bad?: boolean }) {
  return (
    <div className={`stat${bad ? " csv-stat-bad" : ""}`}>
      <span className="stat-label">{label}</span>
      <span className="stat-value">{value}</span>
    </div>
  );
}

function Preview({
  result,
  file,
  choices,
  filter,
  setFilter,
  busy,
  change,
  choose,
}: {
  result: CatalogCsvResult;
  file: ProductCsvFile;
  choices: Required<CatalogCsvChoices>;
  filter: RowFilter;
  setFilter: (f: RowFilter) => void;
  busy: boolean;
  change: (patch: Partial<Required<CatalogCsvChoices>>) => void;
  choose: () => void;
}) {
  const grouped = useMemo(() => groupCatalogIssues(result), [result]);
  const warnings = result.issues.filter((i) => i.severity === "warning").length;
  const rowWarnings = result.rows.filter((r) => grouped.byRow.get(r.row)?.some((n) => n.severity === "warning")).length;
  const shown = result.rows.filter((r) => {
    if (filter === "problems") return r.action === "error";
    if (filter === "warnings") return grouped.byRow.get(r.row)?.some((n) => n.severity === "warning");
    return true;
  });
  const sum = summariseCatalogResult(result);

  return (
    <>
      <p>
        <strong>{file.name}</strong>{" "}
        <button className="btn btn-ghost" onClick={choose} disabled={busy}>
          Choose a different file
        </button>
      </p>
      <p className="muted small">This is a preview. Nothing has been saved yet.</p>

      <div className="stats csv-stats" aria-live="polite">
        <Stat label="Items to add" value={result.itemsCreated} />
        <Stat label="Items to update" value={result.itemsUpdated} />
        <Stat label="Sizes to add" value={result.variantsCreated} />
        <Stat label="Sizes to update" value={result.variantsUpdated} />
        <Stat label="Categories to add" value={result.categoriesCreated} />
        <Stat label="No change" value={result.unchanged} />
        <Stat label="Warnings" value={warnings} />
        <Stat label="Rows with a problem" value={result.failed} bad={result.failed > 0} />
      </div>

      {grouped.fileNotes.length > 0 && (
        <ul className="csv-notes">
          {grouped.fileNotes.map((n, i) => (
            <li key={i} className={n.severity === "error" ? "csv-note-error" : "csv-note-warn"}>
              <strong>{n.severity === "error" ? "Problem:" : "Note:"}</strong> {n.text}
            </li>
          ))}
        </ul>
      )}

      {result.failed > 0 && (
        <div className="banner csv-banner" role="alert">
          <span>
            {result.failed} {result.failed === 1 ? "row has" : "rows have"} a problem and will not be imported. Rows are numbered like in
            your spreadsheet, where row 1 is the heading row.
          </span>
        </div>
      )}

      {result.rows.length > 0 && (
        <>
          <div className="seg" role="group" aria-label="Show rows">
            {(["all", "problems", "warnings"] as RowFilter[]).filter((f) => f !== "warnings" || rowWarnings > 0).map((f) => (
              <button
                key={f}
                type="button"
                aria-pressed={filter === f}
                className={filter === f ? "on" : ""}
                onClick={() => setFilter(f)}
              >
                {f === "all" ? "All rows" : f === "problems" ? `Problems (${result.failed})` : `Warnings (${rowWarnings})`}
              </button>
            ))}
          </div>
          <div className="csv-scroll">
            <table className="table csv-table">
              <thead>
                <tr>
                  <th className="num">Row</th>
                  <th>Item</th>
                  <th>Size</th>
                  <th>What will happen</th>
                  <th>Details</th>
                </tr>
              </thead>
              <tbody>
                {shown.slice(0, rowLimit).map((r) => {
                  const notes = grouped.byRow.get(r.row) ?? [];
                  return (
                    <tr key={r.row} className={r.action === "error" ? "csv-row-failed" : ""} data-action={r.action}>
                      <td className="num">{r.row}</td>
                      <td>{r.item}</td>
                      <td>{r.variant ?? ""}</td>
                      <td>
                        {r.action === "error" && <span aria-hidden="true">⚠ </span>}
                        {csvActionText[r.action]}
                      </td>
                      <td>
                        {r.message && r.action !== "error" && <div className="muted">{r.message}</div>}
                        {notes.map((p, i) => (
                          <div key={i} className={p.severity === "error" ? "csv-note-error" : "csv-note-warn"}>
                            {p.severity === "warning" ? "Note: " : ""}
                            {p.text}
                          </div>
                        ))}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {shown.length > rowLimit && (
            <p className="muted small">
              Showing the first {rowLimit} of {shown.length} rows. The numbers above cover the whole file.
            </p>
          )}
          {shown.length === 0 && <p className="muted small">No rows to show for this choice.</p>}
        </>
      )}
      {result.rows.length === 0 && <p className="empty">There are no items in this file.</p>}

      <fieldset className="csv-options" disabled={busy}>
        <legend>Choices</legend>
        <label className="check">
          <input type="checkbox" checked={choices.updateExisting} onChange={(e) => change({ updateExisting: e.target.checked })} />
          Update items and sizes I already have
        </label>
        {result.failed > 0 && (
          <label className="check">
            <input type="checkbox" checked={choices.skipBadRows} onChange={(e) => change({ skipBadRows: e.target.checked })} />
            Skip the rows with a problem and import the rest
          </label>
        )}
        <p className="muted small csv-hint">A blank cell means "leave this as it is", never "erase it". Tillbase makes a backup before it imports.</p>
      </fieldset>

      {result.failed > 0 && !choices.skipBadRows && (
        <p className="muted small">
          Nothing will be imported until every problem is fixed. Fix the marked rows in your spreadsheet and choose the file again, or
          tick the box above to import the good rows only.
        </p>
      )}
      {sum.changes === 0 && result.failed === 0 && result.rows.length > 0 && (
        <p className="muted small">Everything in this file is already in Tillbase, so there is nothing to import.</p>
      )}
    </>
  );
}

function Done({ result }: { result: CatalogCsvResult }) {
  const grouped = useMemo(() => groupCatalogIssues(result), [result]);
  const failedRows = result.rows.filter((r) => r.action === "error");

  if (result.nothingWritten) {
    return (
      <>
        <div className="banner csv-banner" role="alert">
          <span>Nothing was saved. Your catalogue has not changed.</span>
        </div>
        <ul className="csv-notes">
          {grouped.fileNotes
            .filter((n) => n.severity === "error" && !/onError|abort/i.test(n.text))
            .map((n, i) => (
              <li key={i} className="csv-note-error">
                {n.text}
              </li>
            ))}
          {failedRows.map((r) => (
            <li key={r.row} className="csv-note-error">
              Row {r.row} ({r.item}): {(grouped.byRow.get(r.row) ?? []).map((p) => p.text).join("; ") || "problem"}
            </li>
          ))}
        </ul>
      </>
    );
  }

  return (
    <>
      <p className="csv-ok" role="status">
        Done. Your catalogue has been updated. You can undo this import from the first screen.
      </p>
      <div className="stats csv-stats">
        <Stat label="Items added" value={result.itemsCreated} />
        <Stat label="Items updated" value={result.itemsUpdated} />
        <Stat label="Sizes added" value={result.variantsCreated} />
        <Stat label="Sizes updated" value={result.variantsUpdated} />
        <Stat label="Categories added" value={result.categoriesCreated} />
        <Stat label="Skipped" value={result.skipped} />
        <Stat label="Not imported" value={result.failed} bad={result.failed > 0} />
      </div>
      {failedRows.length > 0 && (
        <>
          <p>These rows were not imported. Fix them in your spreadsheet and import the file again.</p>
          <ul className="csv-notes">
            {failedRows.map((r) => (
              <li key={r.row} className="csv-note-error">
                Row {r.row} ({r.item}): {(grouped.byRow.get(r.row) ?? []).map((p) => p.text).join("; ") || "problem"}
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
