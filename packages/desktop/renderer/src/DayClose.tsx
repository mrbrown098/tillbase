import { useCallback, useEffect, useState } from "react";
import type { DayCloseReport } from "../../shared/api";
import { api } from "./api";
import { useApp } from "./context";
import { dayInWords, formatClock, isoDay } from "./format";
import { methodRows, stepDay, validDay, varianceWords } from "./day-close-model";

/**
 * The end-of-day report for one business day. Every figure is worked out by the backend; this screen only lays them out.
 * Needs the "reports.view" permission. Profit is shown only when the backend sends it (people with "finance.view").
 */
export function DayClose() {
  const { can, money, settings, toast } = useApp();
  const allowed = can("reports.view");
  const today = isoDay();
  const [day, setDay] = useState(today);
  const [report, setReport] = useState<DayCloseReport | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const load = useCallback(
    async (d: string) => {
      setLoading(true);
      try {
        setReport(await api.dayCloseReport(d));
        setError("");
      } catch (e) {
        setReport(null);
        setError((e as Error).message.replace(/^Error invoking remote method '[^']*': /, "").replace(/^Error: /, ""));
      } finally {
        setLoading(false);
      }
    },
    [],
  );
  useEffect(() => {
    if (allowed) void load(day);
  }, [allowed, day, load]);

  if (!allowed) {
    return (
      <div className="page">
        <h1>Day close</h1>
        <p role="alert">You do not have permission to see the day close report.</p>
      </div>
    );
  }

  const pick = (text: string) => {
    const d = validDay(text);
    if (!d) return;
    if (d > today) {
      toast("That day has not happened yet", "error");
      return;
    }
    setDay(d);
  };

  const r = report;
  const cash = r?.cash;
  const diff = varianceWords(cash?.varianceMinor ?? null, money);

  return (
    <div className="page dc" data-screen="day-close">
      <div className="page-head">
        <div>
          <h1>Day close</h1>
          <p className="muted">{dayInWords(day, settings.locale)}{day === today ? " (today)" : ""}</p>
        </div>
      </div>

      <div className="dc-picker" role="group" aria-label="Choose the day">
        <button className="btn" onClick={() => setDay(stepDay(day, -1, today))}>Earlier day<span className="sr-only">, before {day}</span></button>
        <label className="dc-date">
          <span className="sr-only">Day</span>
          <input type="date" className="input" value={day} max={today} onChange={(e) => pick(e.target.value)} />
        </label>
        <button className="btn" disabled={day >= today} onClick={() => setDay(stepDay(day, 1, today))}>Later day</button>
        <button className="btn" disabled={day === today} onClick={() => setDay(today)}>Today</button>
      </div>

      {error && <p className="form-error" role="alert">{error}</p>}
      {loading && !r && <p className="muted" role="status">Loading…</p>}

      {r && (
        <div aria-busy={loading} className="dc-body">
          {r.warnings.length > 0 && (
            <div className="warn-box" role="note" aria-label="Things to check">
              <strong>Check these</strong>
              <ul>{r.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
            </div>
          )}

          <div className="stats" aria-label="The day in numbers">
            <div className="stat"><span className="stat-label">Sales</span><span className="stat-value">{r.salesCount}</span></div>
            <div className="stat"><span className="stat-label">Sold (before discounts)</span><span className="stat-value">{money(r.grossSalesMinor)}</span></div>
            <div className="stat"><span className="stat-label">Discounts</span><span className="stat-value">{money(r.discountsMinor)}</span></div>
            <div className="stat"><span className="stat-label">Tax</span><span className="stat-value">{money(r.taxMinor)}</span></div>
            <div className="stat"><span className="stat-label">Billed</span><span className="stat-value">{money(r.billedMinor)}</span></div>
            <div className="stat"><span className="stat-label">Refunded ({r.refundCount})</span><span className="stat-value">{money(r.refundedMinor)}</span></div>
            <div className="stat dc-net"><span className="stat-label">Net takings</span><span className="stat-value" data-testid="net-takings">{money(r.netTakingsMinor)}</span></div>
          </div>
          <p className="muted small">
            Net takings = billed, less refunds made today{r.earlierSaleVoids.count > 0 ? ", less earlier sales cancelled today" : ""}.
            {r.voidCount > 0 && ` ${r.voidCount} sale${r.voidCount === 1 ? "" : "s"} rung today ${r.voidCount === 1 ? "was" : "were"} cancelled (${money(r.voidedMinor)}) and not counted.`}
            {r.earlierSaleVoids.count > 0 && ` ${r.earlierSaleVoids.count} sale${r.earlierSaleVoids.count === 1 ? "" : "s"} from an earlier day ${r.earlierSaleVoids.count === 1 ? "was" : "were"} cancelled today (${money(r.earlierSaleVoids.amountMinor)}); they come off today, not the old day.`}
          </p>

          <div className="dc-two">
            <section className="panel" aria-label="Money received">
              <h2>Money received</h2>
              <table className="table">
                <tbody>
                  {methodRows(r.receivedByMethod).map((m) => <tr key={m.key}><th scope="row">{m.label}</th><td className="num">{money(m.minor)}</td></tr>)}
                  <tr><th scope="row">Put on account (not paid yet)</th><td className="num">{money(r.onAccountMinor)}</td></tr>
                </tbody>
              </table>
            </section>
            <section className="panel" aria-label="Money given back">
              <h2>Money given back (refunds)</h2>
              <table className="table">
                <tbody>
                  {methodRows(r.refundsByMethod).map((m) => <tr key={m.key}><th scope="row">{m.label}</th><td className="num">{money(m.minor)}</td></tr>)}
                </tbody>
              </table>
            </section>
          </div>

          <section className="panel" aria-label="Cash drawer">
            <h2>Cash drawer</h2>
            <table className="table">
              <tbody>
                <tr><th scope="row">Cash at the start</th><td className="num">{money(cash!.openingMinor)}</td></tr>
                <tr><th scope="row">Cash sales</th><td className="num">{money(cash!.salesMinor)}</td></tr>
                <tr><th scope="row">Cash put in</th><td className="num">{money(cash!.inMinor)}</td></tr>
                <tr><th scope="row">Cash taken out (including cash refunds)</th><td className="num">{money(cash!.outMinor)}</td></tr>
                <tr><th scope="row">Should be in the drawer</th><td className="num"><strong>{money(cash!.expectedMinor)}</strong></td></tr>
                <tr><th scope="row">Counted</th><td className="num">{cash!.countedMinor === null ? "—" : money(cash!.countedMinor)}</td></tr>
                <tr><th scope="row">Difference</th><td className={`num ${diff.tone === "bad" ? "bad-text" : ""}`} data-testid="variance">{diff.text}</td></tr>
              </tbody>
            </table>
          </section>

          <section aria-label="Shifts">
            <h2 className="section">Shifts that started today</h2>
            {r.shifts.length === 0 ? (
              <p className="muted">No shift was opened on this day.</p>
            ) : (
              <div className="table-scroll" tabIndex={0} role="region" aria-label="Shifts table, scrolls sideways on a small screen">
                <table className="table">
                  <thead>
                    <tr><th>Cashier</th><th>Opened</th><th>Closed</th><th className="num">Start cash</th><th className="num">Cash sales</th><th className="num">Should be</th><th className="num">Counted</th><th>Difference</th></tr>
                  </thead>
                  <tbody>
                    {r.shifts.map((s) => {
                      const v = varianceWords(s.varianceMinor, money);
                      return (
                        <tr key={s.shiftId}>
                          <td>{s.userName}</td>
                          <td>{formatClock(s.openedAt)}</td>
                          <td>{s.closedAt ? formatClock(s.closedAt) : <span className="badge badge-warn">Still open</span>}</td>
                          <td className="num">{money(s.openingCashMinor)}</td>
                          <td className="num">{money(s.cashSalesMinor)}</td>
                          <td className="num">{money(s.expectedCashMinor)}</td>
                          <td className="num">{s.countedCashMinor === null ? "—" : money(s.countedCashMinor)}</td>
                          <td className={v.tone === "bad" ? "bad-text" : ""}>{v.text}{s.note ? <div className="muted small">{s.note}</div> : null}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {r.profit && (
            <section className="panel" aria-label="Profit">
              <h2>Profit</h2>
              <table className="table">
                <tbody>
                  <tr><th scope="row">Cost of what was sold</th><td className="num">{money(r.profit.cogsMinor)}</td></tr>
                  <tr><th scope="row">Gross profit</th><td className="num"><strong>{money(r.profit.grossProfitMinor)}</strong></td></tr>
                </tbody>
              </table>
              {r.profit.costMissing && <p className="muted small">Some items have no cost price, so the real profit is probably lower than this.</p>}
            </section>
          )}
          <p className="muted small">Made {dayInWords(r.generatedAt.slice(0, 10), settings.locale)} at {formatClock(r.generatedAt)}.</p>
        </div>
      )}
    </div>
  );
}
