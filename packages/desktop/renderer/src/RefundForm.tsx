import { useEffect, useMemo, useRef, useState } from "react";
import type { Sale } from "@tillbase/core";
import type { Refund, RefundableSale, RefundMethod } from "../../shared/api";
import { api } from "./api";
import { useApp } from "./context";
import { formatDateTime } from "./format";
import { Modal, PrintArea } from "./Modal";
import { amountSummary, buildRefund, methodWords, pickAll, readQty, refundError, MAX_REASON, type Picks } from "./refund-model";

type Step = "form" | "confirm" | "done";

/**
 * Give money back for a sale. Only people with the refund permission (a manager or the owner) get here. The screen chooses
 * what comes back and why; the backend works out the amounts, takes cash from the open shift and writes the audit trail.
 * A request id is kept until it succeeds, so pressing Confirm twice, or retrying after a slow answer, never refunds twice.
 */
export function RefundForm({ sale, onClose, onDone }: { sale: Sale; onClose: () => void; onDone: () => void }) {
  const { money, toast } = useApp();
  const [info, setInfo] = useState<RefundableSale | null>(null);
  const [picks, setPicks] = useState<Picks>({});
  const [reason, setReason] = useState("");
  const [method, setMethod] = useState<RefundMethod>("cash");
  const [reference, setReference] = useState("");
  const [restock, setRestock] = useState(true);
  const [step, setStep] = useState<Step>("form");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ refund: Refund; slip: string } | null>(null);
  const requestId = useRef(crypto.randomUUID());

  useEffect(() => {
    api.refundableSale(sale.id).then(setInfo).catch((e) => setError(refundError((e as Error).message)));
  }, [sale.id]);

  const summary = useMemo(() => (info ? amountSummary(info, picks) : { exactMinor: null, lines: 0 }), [info, picks]);

  if (!info) {
    return (
      <Modal title={`Refund ${sale.receiptNo}`} onClose={onClose}>
        {error ? <p className="form-error" role="alert">{error}</p> : <p className="muted">Loading…</p>}
        <div className="modal-actions"><button className="btn" onClick={onClose}>Close</button></div>
      </Modal>
    );
  }

  const form = { picks, reason, method, reference, restock };
  const built = buildRefund(info, form, requestId.current);

  const review = () => {
    setError("");
    if ("error" in built) return setError(built.error);
    setStep("confirm");
  };

  const confirm = async () => {
    if ("error" in built || busy) return;
    setBusy(true);
    setError("");
    try {
      const refund = await api.refundSale(built.input);
      let slip = "";
      try { slip = await api.refundReceiptText(refund.id); } catch { /* the refund is made; the slip can be printed later */ }
      setResult({ refund, slip });
      setStep("done");
      toast("Refund made");
      onDone();
    } catch (e) {
      setError(refundError((e as Error).message));
      setStep("form");
    } finally {
      setBusy(false);
    }
  };

  const chosen = info.lines.filter((l) => (readQty(picks[l.saleItemId]) ?? 0) > 0);

  return (
    <Modal title={`Refund ${info.receiptNo}`} onClose={onClose} wide>
      <div className="rf" data-screen="refund">
        {step === "form" && (
          <>
            {!info.allowed && (
              <p className="warn-box" role="alert">{info.blockedReason ?? "This sale cannot be refunded in parts."}</p>
            )}
            {info.allowed && (
              <>
                <p className="muted">Choose what the customer is giving back. Nothing happens until you confirm on the next step.</p>
                <div className="presets">
                  <button className="btn" onClick={() => setPicks(pickAll(info.lines))}>Refund the whole sale</button>
                  <button className="btn btn-ghost" onClick={() => setPicks({})}>Clear</button>
                </div>
                <ul className="rf-lines" aria-label="Items on this sale">
                  {info.lines.map((l) => {
                    const done = l.remainingQty <= 0;
                    return (
                      <li key={l.saleItemId} className={`rf-line${done ? " rf-done" : ""}`}>
                        <div className="rf-name">
                          <strong>{l.name}</strong>
                          <span className="muted small">
                            Sold {l.qty} · {money(l.lineTotalMinor)}
                            {l.refundedQty > 0 ? ` · ${l.refundedQty} already refunded` : ""}
                          </span>
                        </div>
                        {done ? (
                          <span className="muted">Fully refunded</span>
                        ) : (
                          <div className="rf-qty">
                            <label>
                              <span className="sr-only">Quantity of {l.name} to give back</span>
                              <input
                                className="input"
                                inputMode="decimal"
                                value={picks[l.saleItemId] ?? ""}
                                placeholder="0"
                                onChange={(e) => setPicks({ ...picks, [l.saleItemId]: e.target.value })}
                                aria-invalid={readQty(picks[l.saleItemId]) === null ? true : undefined}
                              />
                            </label>
                            <span className="muted small">of {l.remainingQty}</span>
                            <button className="btn" onClick={() => setPicks({ ...picks, [l.saleItemId]: String(l.remainingQty) })}>All<span className="sr-only"> of {l.name}</span></button>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>

                <p aria-live="polite" className="rf-total">
                  {summary.lines === 0
                    ? "No items chosen yet."
                    : summary.exactMinor !== null
                      ? <>Giving back <strong>{money(summary.exactMinor)}</strong> (tax included).</>
                      : "Part of a line is being refunded. The exact amount is worked out when you confirm and is printed on the slip."}
                </p>

                <label className="rf-field">
                  <span>Why is it being refunded? (kept in the audit log)</span>
                  <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={MAX_REASON} />
                </label>

                <fieldset className="rf-methods">
                  <legend>How is the money given back?</legend>
                  {(Object.keys(methodWords) as RefundMethod[]).map((m) => (
                    <label key={m} className="rf-method">
                      <input type="radio" name="how" checked={method === m} onChange={() => setMethod(m)} /> {methodWords[m]}
                    </label>
                  ))}
                </fieldset>
                {method === "cash" && <p className="muted small">Cash comes out of the drawer of the shift that is open now.</p>}
                {method !== "cash" && (
                  <label className="rf-field">
                    <span>Reference (optional): a card slip or transfer number</span>
                    <input className="input" value={reference} onChange={(e) => setReference(e.target.value)} maxLength={80} />
                  </label>
                )}
                <label className="check">
                  <input type="checkbox" checked={restock} onChange={(e) => setRestock(e.target.checked)} /> Put the items back in stock
                </label>
                <p className="muted small">Leave this ticked only if the items are fine to sell again.</p>
              </>
            )}

            {info.refunds.length > 0 && (
              <details>
                <summary>Earlier refunds on this sale ({info.refunds.length})</summary>
                <ul className="rf-lines" aria-label="Earlier refunds">
                  {info.refunds.map((r) => (
                    <li key={r.id} className="rf-line">
                      <span>{formatDateTime(r.createdAt)} · {r.userName} · {methodWords[r.method]}</span>
                      <strong>{money(r.amountMinor)}</strong>
                    </li>
                  ))}
                </ul>
              </details>
            )}

            {error && <p className="form-error" role="alert">{error}</p>}
            <div className="modal-actions">
              <button className="btn" onClick={onClose}>Cancel</button>
              {info.allowed && <button className="btn btn-primary" onClick={review} disabled={summary.lines === 0}>Review the refund</button>}
            </div>
          </>
        )}

        {step === "confirm" && "input" in built && (
          <>
            <h3>Check, then confirm</h3>
            <ul className="rf-lines" aria-label="Refund summary">
              {chosen.map((l) => (
                <li key={l.saleItemId} className="rf-line"><span>{l.name}</span><strong>× {readQty(picks[l.saleItemId])}</strong></li>
              ))}
            </ul>
            <p>{summary.exactMinor !== null ? <>Give back <strong>{money(summary.exactMinor)}</strong></> : "The amount is worked out now and printed on the slip"} · {methodWords[method]}.</p>
            <p>Reason: {built.input.reason}</p>
            <p>{restock ? "The items go back in stock." : "The items do not go back in stock."}</p>
            {error && <p className="form-error" role="alert">{error}</p>}
            <div className="modal-actions">
              <button className="btn" onClick={() => setStep("form")} disabled={busy}>Back</button>
              <button className="btn btn-danger" onClick={() => void confirm()} disabled={busy}>Confirm refund</button>
            </div>
          </>
        )}

        {step === "done" && result && (
          <>
            <p className="rf-ok" role="status">
              Refund made: <strong>{money(result.refund.amountMinor)}</strong> · {methodWords[result.refund.method]} · {result.refund.receiptNo}
            </p>
            <div className="modal-actions">
              {result.slip && <button className="btn" onClick={() => window.print()}>Print refund slip</button>}
              <button className="btn btn-primary" onClick={onClose}>Done</button>
            </div>
            {result.slip && <PrintArea text={result.slip} />}
          </>
        )}
      </div>
    </Modal>
  );
}
