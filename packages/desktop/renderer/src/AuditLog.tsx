import { useCallback, useEffect, useRef, useState } from "react";
import type { User } from "@tillbase/core";
import type { AuditEntry, AuditQuery } from "../../shared/api";
import { api } from "./api";
import { useApp } from "./context";
import { formatDateTime, isoDay } from "./format";
import { actionWords, appendPage, detailLines } from "./audit-model";

const PAGE = 100;

/** Who did what and when, newest first. Owner only (the "audit.view" permission). Read-only: nothing here can be changed. */
export function AuditLog() {
  const { can } = useApp();
  const allowed = can("audit.view");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [action, setAction] = useState("");
  const [userId, setUserId] = useState("");
  const [rows, setRows] = useState<AuditEntry[]>([]);
  const [more, setMore] = useState(false);
  const [people, setPeople] = useState<User[]>([]);
  const [actions, setActions] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState<number | null>(null);
  const run = useRef(0);

  const query = useCallback(
    (before?: number): AuditQuery => ({
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
      ...(action ? { action } : {}),
      ...(userId ? { userId } : {}),
      limit: PAGE,
      ...(before !== undefined ? { beforeSeq: before } : {}),
    }),
    [from, to, action, userId],
  );

  const load = useCallback(async () => {
    const mine = ++run.current;
    setLoading(true);
    try {
      const page = await api.listAudit(query());
      if (mine !== run.current) return;
      setRows(page);
      setMore(page.length === PAGE);
      setActions((known) => [...new Set([...known, ...page.map((e) => e.action)])].sort());
      setError("");
    } catch (e) {
      if (mine === run.current) setError((e as Error).message.replace(/^Error invoking remote method '[^']*': /, "").replace(/^Error: /, ""));
    } finally {
      if (mine === run.current) setLoading(false);
    }
  }, [query]);

  useEffect(() => {
    if (allowed) void load();
  }, [allowed, load]);
  useEffect(() => {
    if (allowed) api.listStaff().then(setPeople).catch(() => undefined);
  }, [allowed]);

  const older = async () => {
    const last = rows[rows.length - 1];
    if (!last) return;
    setLoading(true);
    try {
      const page = await api.listAudit(query(last.seq));
      setRows((r) => appendPage(r, page));
      setMore(page.length === PAGE);
      setActions((known) => [...new Set([...known, ...page.map((e) => e.action)])].sort());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  };

  if (!allowed) {
    return (
      <div className="page">
        <h1>Audit log</h1>
        <p role="alert">Only the owner can see the audit log.</p>
      </div>
    );
  }

  const filtered = Boolean(from || to || action || userId);
  const today = isoDay();
  return (
    <div className="page al" data-screen="audit-log">
      <div className="page-head">
        <div>
          <h1>Audit log</h1>
          <p className="muted">A record of who did what, newest first. It cannot be changed or deleted from here.</p>
        </div>
      </div>

      <div className="panel al-filters" role="search" aria-label="Filter the audit log">
        <label className="al-field"><span>From</span><input type="date" className="input" value={from} max={to || today} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="al-field"><span>To</span><input type="date" className="input" value={to} min={from || undefined} max={today} onChange={(e) => setTo(e.target.value)} /></label>
        <label className="al-field">
          <span>Person</span>
          <select className="input" value={userId} onChange={(e) => setUserId(e.target.value)}>
            <option value="">Everyone</option>
            {people.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
        </label>
        <label className="al-field">
          <span>What happened</span>
          <select className="input" value={action} onChange={(e) => setAction(e.target.value)}>
            <option value="">Anything</option>
            {actions.map((a) => <option key={a} value={a}>{actionWords(a)}</option>)}
          </select>
        </label>
        {filtered && <button className="btn" onClick={() => { setFrom(""); setTo(""); setAction(""); setUserId(""); }}>Clear filters</button>}
      </div>

      {error && <p className="form-error" role="alert">{error}</p>}
      {loading && rows.length === 0 && <p className="muted" role="status">Loading…</p>}
      {!loading && !error && rows.length === 0 && <p className="muted">{filtered ? "Nothing matches these filters." : "Nothing has been recorded yet."}</p>}

      {rows.length > 0 && (
        <ul className="al-list" aria-label="Audit entries" aria-busy={loading}>
          {rows.map((e) => {
            const lines = detailLines(e.detail);
            const isOpen = open === e.seq;
            return (
              <li key={e.seq} className="al-row">
                <div className="al-head">
                  <strong>{actionWords(e.action)}</strong>
                  <span className="muted small">{formatDateTime(e.at)} · {e.userName ?? "The system"}</span>
                </div>
                <div className="al-summary">{e.summary}</div>
                {lines.length > 0 && (
                  <>
                    <button className="btn al-more" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : e.seq)}>
                      {isOpen ? "Hide details" : "Show details"}<span className="sr-only"> for entry {e.seq}</span>
                    </button>
                    {isOpen && <ul className="al-detail" aria-label={`Details of entry ${e.seq}`}>{lines.map((l, i) => <li key={i}>{l}</li>)}</ul>}
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {more && <button className="btn" disabled={loading} onClick={() => void older()}>Show older entries</button>}
    </div>
  );
}
