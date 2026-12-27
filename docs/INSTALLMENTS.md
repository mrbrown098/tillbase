# Installment / credit sales pack (design)

**Status: phase 1 is built (migration v27, `installments.ts`, API in `shared/api.ts`, see "Phase 1 as built" at the end). Repossession records, reminders, screens and the later phases are still design only.** It makes no claim about any law, tax rule, interest or consumer-credit regulation, licensing, or the legal standing of a contract, guarantee or repossession in any country. Rules on these differ by country and change. Wording shown to customers (receipts, reminders, agreement text) is **entered by the shop owner**, never supplied by Tillbase as legal text. A real rollout needs review by someone qualified for the country concerned.

Examples use synthetic data ("Item A", "Customer A"). Nothing here assumes a product, a brand, a currency or a price.

## 1. The idea
Many shops sell expensive things (an appliance, a bike, a car, furniture, a phone) for a part-payment now and the rest over months. Today Tillbase has *khata* (a running balance per customer, `customer_ledger` with account `credit`). Khata has no schedule, no due dates, no goods held as security, no guarantor. The Installments pack adds an **agreement** per sale, with a schedule of dues, and keeps the money in the same customer ledger so one customer still has one honest balance.

It is a pack in the sense of docs/BUSINESS-PACKS.md: extra tables, a few engine hooks, screens, default settings; it never changes how sales, tax, shifts or the audit trail work. With the pack off, the app behaves exactly as today.

## 2. Words used
- **Agreement**: the installment contract for one sale. Has a customer, optional guarantor, the goods, the amounts and the schedule.
- **Advance** (down payment): what is paid at the time of sale.
- **Financed amount**: total − advance.
- **Charge**: an optional extra amount (a markup or service charge) the owner adds to the financed amount, shown to the customer as a plain number. The pack does not calculate "interest rates" or use that word; see 4.2.
- **Due**: one scheduled payment (number, date, amount).
- **Late fee**: an optional extra charge when a due is paid late, by a rule the owner configures (section 6).
- **Repossession record**: a log of the shop taking goods back, with the money consequences recorded. It is a record of what the owner did, not legal advice.

## 3. Goals, non-goals
**Goals:** a clear schedule anyone can read; every rupee/dollar (all money integer minor units) traceable to a ledger row; payments of any size at any time; reminders without cloud; a printed receipt and statement; works offline; nothing silently changes the past.

**Non-goals:** legal contract text; interest or APR computation and disclosure formats; credit scoring or bureau reporting; collection-agency features; auto-debit or payment gateways; tax rules for charges or late fees; insurance; vehicle registration or title transfer; any automatic action against a customer (every escalation is a human decision).

## 4. Data model
All tables are additive (new migration, v26 or the next free one). Money columns are `INTEGER` minor units. Dates are `TEXT` `YYYY-MM-DD` (due dates, in the shop's local calendar day, as in `dates.ts`) and ISO instants for `created_at`. Ids are `TEXT` like the rest of the schema. Nothing is hard-coded about what is sold.

### 4.1 Tables
```
installment_plans            -- reusable templates, optional
  id, name, installments (count), period ('week'|'month'|'custom_days'), period_days,
  advance_min_percent  (basis points, nullable), charge_mode ('none'|'flat'|'percent_of_financed'),
  charge_value (minor or basis points), late_policy_id (nullable), active, created_at

installment_agreements
  id, number (human code, e.g. "IN-000123", unique), sale_id (UNIQUE, nullable until finalised),
  customer_id, guarantor_id (nullable, -> installment_people),
  status ('draft'|'active'|'completed'|'defaulted'|'repossessed'|'cancelled'|'written_off'),
  total_minor, advance_minor, charge_minor, financed_minor,     -- financed = total - advance + charge
  first_due_date, period, period_days, installments,
  late_policy_json (a frozen copy of the policy at signing), terms_text (owner-written, printed as is),
  note, user_id, created_at, closed_at

installment_goods            -- what was sold under the agreement (one or more lines)
  id, agreement_id, sale_item_id (nullable), description, quantity,
  identifier_kind ('serial'|'imei'|'chassis'|'engine'|'plate'|'other', nullable), identifier (nullable),
  agreed_value_minor

installment_dues             -- the schedule
  id, agreement_id, seq, due_date, amount_minor, paid_minor (derived, see 4.3), status ('open'|'partial'|'paid'|'waived'),
  UNIQUE(agreement_id, seq)

installment_payments         -- every receipt, append-only
  id, agreement_id, amount_minor, method ('cash'|'card'|'transfer'), received_at, user_id,
  ledger_entry_id (-> customer_ledger), shift_id (nullable), reference, note, voided_by (nullable)

installment_allocations      -- which dues a payment covered (and fees)
  id, payment_id, due_id (nullable), fee_id (nullable), amount_minor

installment_fees             -- late fees and other charges, append-only
  id, agreement_id, due_id (nullable), kind ('late'|'other'), amount_minor, basis_date, rule_note, created_at, waived_by (nullable), waived_reason

installment_people           -- guarantors (could be reused for any "related person")
  id, agreement_id, name, phone, address, id_number (free text, owner-defined label), relation, note

installment_reminders
  id, due_id, channel ('print'|'sms_text'|'call'|'visit'|'note'), planned_for, done_at, user_id, note

installment_events           -- history of the agreement (reschedule, status change, repossession, write-off)
  id, agreement_id, kind, payload_json, user_id, created_at

repossessions
  id, agreement_id, repossessed_at, user_id, reason (free text), goods_condition (free text),
  value_credited_minor, expenses_minor, restocked_product_id (nullable), note
```
Constraints worth stating: `advance_minor + (financed − charge) = total_minor`; sum of dues = `financed_minor` (the last due absorbs the rounding remainder, so no minor unit is lost); `paid_minor` per due and per agreement is never stored as a free number but derived from allocations (a cached column is allowed only if a trigger keeps it equal, as the customer ledger does for `wallet_minor`). Payments, fees and events cannot be updated or deleted (same `BEFORE UPDATE/DELETE ... RAISE(ABORT)` triggers as the customer ledger); a mistake is corrected by a reversing row.

### 4.2 Charges without "interest"
The pack supports three plain modes: **none** (price spread over the dues), **flat** (a fixed amount added), **percent of financed** (computed once at signing and then frozen as a number). The agreement stores the resulting `charge_minor`; the schedule is plain arithmetic on that number. There is no compounding, no daily accrual and no APR. If a country or customer needs those, that is future work needing proper review. The signing screen shows total, advance, charge, financed amount and every due, so the customer sees the same numbers Tillbase uses.

### 4.3 Relationship to the existing ledger
The customer's money stays in `customer_ledger` (account `credit`, positive = owes the shop). At activation one `credit_sale` row for `financed_minor` is posted (linked to the sale); each payment posts a `repayment` row; late fees post a charge row; waivers, write-offs and repossession credits post `adjust`/`writeoff` rows. Consequences:
- The customer's khata balance equals everything they owe, installments included, and the existing credit limit check applies (the owner decides whether installment balances count; default: they do).
- Reports that read the ledger stay right without being changed.
- Agreement-level numbers (outstanding, overdue) are computed from dues and allocations and must always equal the ledger rows tagged with that agreement. A "check my data" rule verifies this and lists mismatches.
New ledger `reason` values (for example `installment_fee`) need the same table-rebuild migration used in v9; the old rows are copied unchanged, with a fixture test.

## 5. Flows
1. **Quote**: pick goods (from stock or free text for items not in stock, e.g. a used vehicle), a template or custom terms. Pure calculation, nothing saved. Shows the schedule.
2. **Sign** (checkout): inside one transaction: create the sale (advance as the cash/card/transfer payment, financed amount on account), stock movements for the goods, agreement, goods lines, dues, guarantor, ledger row, audit. If anything fails, nothing is written. A refusal reason is shown in plain words (customer over limit, advance below the template minimum, goods out of stock).
3. **Receive a payment**: choose the agreement, amount, method. Default allocation: oldest due first, late fees first, or dues first, by owner setting (one setting, shown on the receipt). Overpayment applies forward to the next dues; a payment can be larger than the dues, up to the balance. Posts allocation rows, a ledger `repayment`, and adds to the open shift's expected cash if cash. Prints a receipt with: receipt number, agreement number, amount, method, what it covered, remaining balance, next due date and amount.
4. **Early settlement**: pay the remaining balance; the owner chooses whether any unpaid late fees are waived. Whether the charge is reduced for early settlement is an owner decision entered as a waiver or adjustment with a reason; Tillbase makes no rule about it.
5. **Reschedule**: owner (permission) changes remaining dues (new dates and/or amounts) with a reason. The old dues are marked superseded in `installment_events` and new rows are written; totals must still add up. Never edits a paid due.
6. **Void a payment**: reverses ledger and allocations with a reason, within the same rules as voiding sales (permission, audited, shift effects).
7. **Close**: when all dues are paid the agreement becomes `completed`; a "paid in full" note can be printed. If the shop holds a document or a key as security, the owner records its return as a note; the pack does not track documents.
8. **Default and repossession** (section 8).

## 6. Late fee policy (configurable)
One `late_policy` per template or agreement, frozen into the agreement at signing so later setting changes do not alter old agreements (a deliberate choice; the owner can change an agreement explicitly, audited).
- `grace_days` (0 by default): days after the due date with no fee.
- `kind`: `none` | `flat` (fixed amount per late due) | `percent_of_due` (basis points of the unpaid part, once) | `flat_per_period` (fixed amount per full `period_days` late, for example per week).
- `cap_minor` and/or `cap_percent_of_due`: a ceiling per due and per agreement.
- `apply`: `automatic_on_open` (computed when the app is opened or the day closes) or `manual` (a "suggested fees" list the owner approves).
- `compound`: always **no**. Fees never earn fees.
Fee rows are append-only and each states its basis (due, days late, rule); a fee can be waived by a permitted user with a reason, which posts the reversal, never a delete. The policy is described to the customer in the owner-written terms text, because only the owner can know what is allowed where they operate; Tillbase shows the computed amounts, not legal statements. Computation takes the injected clock (`dates.ts`) so tests are deterministic.

## 7. Reminders, receipts, statements
- **Reminders (offline, no cloud):** a daily list "due today / due in N days / overdue by N days", sorted by days overdue then amount, with phone numbers and a "contacted" log (channel, note, date). Printing a letter-style reminder uses owner-written text with placeholders (`{customer}`, `{amount}`, `{due_date}`, `{agreement}`). Sending SMS/WhatsApp is out of scope; the list can open the phone's own link (`tel:` / a prefilled text) from the screen, which is W2's decision. No message is ever sent automatically.
- **Receipts:** payment receipt (above) and agreement print (all numbers, the dues table, guarantor name, goods with identifiers, the owner's terms text, a signature line). Thermal and A4/PDF variants use the existing print routing and PDF fallback (docs/printing.md).
- **Statement:** per agreement and per customer: opening, each due and payment, fees, balance, next due, as print/PDF/CSV.

## 8. Guarantor, default and repossession records
- **Guarantor:** a person row with name, phone, address, an owner-labelled ID field and relation. Optional; can be set at signing or added later (audited). They appear on the agreement print and on the reminder screen. Tillbase does not state what a guarantor is liable for.
- **Defaulted status:** a manual action by a permitted user ("mark as defaulted", reason). Optionally *suggested* when a due is N days overdue (owner setting). Nothing automatic follows.
- **Repossession record:** the owner records that goods were taken back: date, who, reason, goods condition, the **value credited** to the customer's balance (an owner-entered amount, never computed by the app), any costs, and whether the item is returned to stock (a `stock_movement` at that value, as a used item or free text). The balance effect is an ordinary ledger adjustment with a reason; the agreement becomes `repossessed`; any shortfall stays on the customer ledger or is written off by a separate, audited write-off. The record is history and arithmetic only. Whether and how goods may be taken back, and what must be refunded or notified, are matters of local law the owner must check.
- **Write-off:** uses the existing `writeoff` ledger reason with permission and reason.

## 9. Permissions and audit
New permissions (in `permissions.ts`, enforced in `handlers.ts`): `installments.view`, `installments.create` (sign), `installments.collect` (receive payments), `installments.manage` (reschedule, waive fees, void a payment, change status, repossession, write-off), `installments.settings` (templates, late policy, terms text). Cashier default: view + collect; manager: all but settings; owner: all. Every action writes an audit row; the agreement keeps its own `installment_events` history. The owner-view phone and station screens see agreements only if the corresponding permission is on that device's ceiling (docs/adr/0001-stations.md); kitchen/bar stations never do.

## 10. Reports
- **Outstanding by customer / agreement** (total financed, paid, remaining).
- **Dues calendar** (what is expected this week/month, by day).
- **Overdue ageing** (1–30, 31–60, 61–90, 90+ days; bucket sizes configurable) with amounts and customers.
- **Collections** (payments received per day/user/method; feeds day close and shift totals like any other payment).
- **Late fees charged / waived.**
- **Agreement book**: count and value by status; defaulted and repossessed list with recorded outcomes.
- **Per-item margin**: price vs cost of the goods, shown with charge separately.
All reports are CSV-exportable and use `report-range.ts` dates and integer minor units. Accounting export (`accounting-export.ts`) gets the payments through the existing ledger rows; how a charge or fee is classified is the owner's accountant's call, and no tax treatment is built in.

## 11. Engine hooks
- `SaleService.checkout`: when a sale carries an agreement draft, a guard validates and, inside the same transaction, writes agreement + dues + ledger row. Pack off: no-op.
- `RefundService`: a refund of an agreement sale is refused with a plain message unless the owner uses the "cancel agreement" flow, which reverses dues and ledger and returns stock. (Never silently.)
- Day close and shifts: installment payments are normal payments tagged with the agreement.
- "Check my data" gains rules: dues sum equals financed amount; allocations sum equals payments; agreement balance equals tagged ledger rows; no negative remaining on an active agreement.

## 12. API sketch (`shared/api.ts`, W1 side)
`quoteInstallment`, `signInstallment`, `listInstallments`, `getInstallment`, `collectInstallment`, `voidInstallmentPayment`, `rescheduleInstallment`, `waiveInstallmentFee`, `setInstallmentStatus`, `recordRepossession`, `listInstallmentReminders`, `logInstallmentReminder`, `installmentReport`, `listInstallmentPlans`, `saveInstallmentPlan`, `printInstallment`. Each one is permission-checked in `handlers.ts`, audited, and integer-minor-unit.

## 13. Tests planned
Schedule rounding (dues always sum to the financed amount, for 1, 2, 3, 7, 12, 36 dues and odd amounts); advance rules; payment allocation orders; overpayment; early settlement; void; reschedule never touches paid dues; late fee kinds, grace, caps, no compounding, waiver; injected clock; sign transaction rollback (failure leaves no sale, stock, agreement, or ledger row); ledger parity check; permissions; audit rows; migration fixture (existing v-previous rows survive, pack empty); pack-off equals today's behaviour (existing suite unchanged); Windows/macOS/Linux receipt printing through the existing routing tests.

## 14. Suggested order (small PRs)
1. Schema and `InstallmentService`: quote + sign + schedule + ledger, no UI (tests above).
2. Payments, allocations, receipts, void.
3. Late fee policy and suggested-fees list.
4. Reminders list and statements.
5. Reschedule, default, repossession record, write-off.
6. Reports and "check my data" rules.
7. W2 screens throughout, shown only when the pack is on.

## 15. Open questions (for the first real customer)
- Which goods first (appliances, phones, bikes, cars)? Decides whether identifiers (serial/chassis/plate) are mandatory.
- Are charges quoted as a flat amount, a percentage, or only in the price? The signing screen wording depends on it.
- Do installment balances count toward the khata credit limit by default?
- Who holds documents or keys as security, and does the shop want a simple "held / returned" checkbox on the agreement?
- Which reminder channels do shops actually use (printed slip, call, a message from their own phone)?
- Do payments arrive only at the counter, or also by transfer to be confirmed later (a "pending confirmation" payment state)?
- Currency and number formats: handled by existing settings; confirm for multi-currency shops (one currency per agreement assumed).


## Phase 1 as built
- **Migration v27** (additive): rebuilds `customer_ledger` to allow reasons `installment_charge`, `installment_fee`, `installment_fee_waiver`, `installment_void` and an `agreement_id` column (all rows and triggers carried over); adds `installment_plans`, `installment_agreements`, `installment_goods`, `installment_dues`, `installment_payments`, `installment_fees`, `installment_allocations`, `installment_people`, `installment_events`.
- **Flow:** the sale is made with the normal `checkout` (customer plus `onAccountMinor`), then `createInstallment({saleId, firstDueDate, planId | terms})`. If that is refused the sale stands as ordinary khata and can be retried. An atomic combined call is future work.
- **API:** `listInstallmentPlans`, `saveInstallmentPlan`, `quoteInstallment`, `createInstallment`, `listInstallments`, `getInstallment`, `listInstallmentDues`, `collectInstallment`, `installmentReceiptText`, `installmentReceipt`, `printInstallmentReceipt`, `assessInstallmentFees`, `waiveInstallmentFee`, `cancelInstallment`.
- **Permissions:** `installments.view/collect` (cashier), `.create/.manage` (manager), `.settings` (owner).
- **Late fees:** kinds none, flat, percent_of_due, flat_per_period; grace days; caps per due and per agreement; apply automatic or manual. "Default band" means the sanity limits `LATE_LIMITS`; the default rule is none. Fees do not compound.
- **Limitations:** no pack on/off switch yet (always available); no repossession, reminders or default/write-off actions; no screens (W2); public `LedgerReason` is unchanged, so statements show installment rows using `InstallmentLedgerReason`/statement kinds `charge`, `fee`, `fee_waived`, `charge_removed`.
- Threat model: [security/installments.md](security/installments.md).
