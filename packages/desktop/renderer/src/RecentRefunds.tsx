import { useEffect, useState } from "react";
import type { Refund } from "../../shared/api";
import { api } from "./api";
import { useApp } from "./context";
import { formatDateTime } from "./format";
import { Modal, PrintArea, ReceiptView } from "./Modal";
import { methodWords } from "./refund-model";

/** The latest refunds, with a way to print a slip again. Shown to people who may refund. */
export function RecentRefunds({ refresh }: { refresh: number }) {
  const { money, toast } = useApp();
  const [refunds, setRefunds] = useState<Refund[]>([]);
  const [slip, setSlip] = useState<{ title: string; text: string } | null>(null);

  useEffect(() => {
    api.recentRefunds(20).then(setRefunds).catch((e) => toast((e as Error).message, "error"));
  }, [refresh, toast]);

  if (refunds.length === 0) return null;
  return (
    <section aria-label="Recent refunds">
      <h2 className="section">Recent refunds</h2>
      <table className="table">
        <thead>
          <tr><th>Slip</th><th>Time</th><th>By</th><th>Given back</th><th className="num">Amount</th><th>Reason</th><th aria-label="Actions" /></tr>
        </thead>
        <tbody>
          {refunds.map((r) => (
            <tr key={r.id}>
              <td className="mono">{r.receiptNo}</td>
              <td>{formatDateTime(r.createdAt)}</td>
              <td>{r.userName}</td>
              <td>{methodWords[r.method]}</td>
              <td className="num">{money(r.amountMinor)}</td>
              <td>{r.reason}</td>
              <td className="actions">
                <button className="btn" onClick={() => api.refundReceiptText(r.id).then((text) => setSlip({ title: r.receiptNo, text })).catch((e) => toast((e as Error).message, "error"))}>
                  Slip<span className="sr-only"> {r.receiptNo}</span>
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {slip && (
        <Modal title={`Refund slip · ${slip.title}`} onClose={() => setSlip(null)}>
          <ReceiptView text={slip.text} />
          <div className="modal-actions">
            <button className="btn" onClick={() => window.print()}>Print</button>
            <button className="btn btn-primary" onClick={() => setSlip(null)}>Close</button>
          </div>
          <PrintArea text={slip.text} />
        </Modal>
      )}
    </section>
  );
}
