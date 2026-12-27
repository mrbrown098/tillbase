# Installments phase 1: threat model

Scope: `InstallmentService`, the installment handlers, the ledger rebuild in migration v27. No legal, tax, interest or consumer-credit claim is made. Terms text is the owner's own words.

| # | Threat | Control |
|---|--------|---------|
| 1 | A cashier edits or deletes a payment, fee or schedule to hide cash | Payments, allocations, events are append-only (triggers). Fees can only be waived (one-way, with reason), never edited or deleted. Dues amounts are frozen at creation. `checkMyData` rules `installment_schedule_mismatch`, `installment_payment_mismatch`, `installment_ledger_mismatch` detect tampering done outside the app. |
| 2 | Double payment from a retry or a double tap | `request_id` is UNIQUE on payments; a repeat returns the first payment. Cash drawer movement is written once. |
| 3 | Overpayment, zero or fractional amounts | Integer minor units only; amount must be 1..outstanding; refused before any write; whole collect runs in one transaction. |
| 4 | Staff gives themselves a friendlier rule | Plans need `installments.settings` (owner). Each agreement freezes its late-fee rule at creation, so editing a plan later changes nothing already agreed. Waiving fees needs `installments.manage`. |
| 5 | Absurd late fees | Values outside the band `LATE_LIMITS` (grace 0–90 days, percent 0.01–20%, period 1–90 days, repeating fee needs a cap) are refused. Fees never compound and never charge on fees. Default rule is none. |
| 6 | Escaping the schedule through other money paths | `voidSale` only works on an agreement with no payments (and cancels it); `refundSale` is refused on a live agreement; khata repayment and write-off cannot dip into balance held by an agreement. |
| 7 | Sale and agreement disagree | The agreement is tied to one completed credit sale (`sale_id` UNIQUE); charge and fees post to the same `customer_ledger` that khata uses. |
| 8 | Ledger rebuild loses rows | v27 copies every row and recreates all triggers; the fixture test proves old rows survive and the guards still fire. |
| 9 | Remote stations abuse it | Handlers enforce permissions per user; station ceilings apply on top (office/counter only). Payment `requestId` makes replays harmless. |
| 10 | Personal data of a guarantor | Stored locally only; no export beyond the agreement view the user may already open. |

Not covered: legal enforceability of any agreement, tax treatment of charges or fees, repossession handling (not built), reminders (not built).
