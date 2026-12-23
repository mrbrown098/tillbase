# Data durability and "check my data"

## What protects the data
- The shop database is opened in **WAL** mode with **synchronous = FULL** (`openDatabase`). A sale is only reported as done after SQLite has been told by the disk that it is written, so a sale the cashier saw finish survives a power cut. A sale cut off halfway is never seen after restart: the whole transaction is there or none of it.
- Foreign keys are on. Every money and stock change runs in one transaction.
- Backups: see the backup screen and `docs/go-live-checklist.md` section F.

## The crash test
`packages/core/test/durability.test.ts` starts a separate process that sells in a loop (and another that stops in the middle of a transaction), kills it with SIGKILL, then reopens the file. It checks: integrity, every sale that was confirmed is there, no sale without items or payment, no half-written transaction.
This proves the process-kill case. It does not prove a real power cut on a real disk or a laptop with a disk that lies about flushing; synchronous=FULL is the best protection SQLite offers, not a guarantee against faulty hardware.

## Check my data
`checkMyData()` in core, `api.checkMyData()` in the app (owner only: `settings.manage`; one audit line, `data.check`). It only reads. Result: `{ ok, checkedAt, findings[], summary }`; each finding has `severity` (`problem` or `note`), `code`, a plain `message`, `count` and a few `examples`.

| code | severity | meaning |
|---|---|---|
| file_damaged | problem | SQLite integrity check failed (or the file cannot be read). Restore a backup. Other checks are skipped. |
| broken_links | problem | foreign key check found records pointing at nothing |
| customer_balance_mismatch | problem | customer points / wallet differ from the sum of their ledger |
| sale_without_lines | problem | completed sale with no items |
| sale_total_mismatch | problem | subtotal - discount + tax differs from total |
| payments_exceed_paid | problem | payments add up to more than the sale's paid amount |
| negative_stock | note | tracked item with stock below zero (a counting issue, not damage) |

Not checked yet: stock values against purchases, cash-drawer totals against shifts, credit (khata) balances. The renderer (W2) has no button for it yet.
