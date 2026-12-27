# Business Packs (design)

**Status: design only. Nothing in this document is built.** It describes how Retail, Pharmacy and Installments could differ from the shared engine without forking it. It makes no claim that Tillbase meets any pharmacy law, licensing rule or standard in any country, and none should be made in the app, the website or the installer. Whoever runs a pharmacy remains responsible for following their local rules; a real rollout needs review by someone qualified in those rules for the country concerned.

## 1. The idea
Tillbase is one engine. A **pack** is a bundle of (a) extra data tables, (b) a few extra rules the engine calls at defined points, (c) screens and (d) default settings. Packs are chosen in first-run setup (today: `business type`, see `business.ts` profiles) and can be switched on or off later. A pack never changes how money, tax, shifts or the audit trail work.

The shop today already has a "retail" and a "pharmacy" profile, but they only change the menu and show a warning (the pharmacy one says plainly there are no batches, expiry, prescription records or controlled-medicine register). This document is what would sit behind turning those "not yet" lines into real features.

## 2. What is shared (no pack needed)
Sales, payments (cash, card, bank transfer, account), refunds and voids, shifts and cash drawer, day close, customers, loyalty, khata, suppliers, purchases and purchase orders, expenses, labour, reports, audit log, backups, owner view, printing, users and permissions, CSV import/export, "check my data". Products carry a barcode and SKU today; stock is a ledger of movements (`stock_movements`) valued at average cost.

## 3. Retail pack
Retail needs the shared engine plus conveniences, not new rules.
- **Barcodes:** several barcodes per item (cases, singles, old and new packaging); today one `barcode` column. Proposal: `item_barcodes(barcode UNIQUE, product_id, variant_id, pack_qty)`, so scanning a carton can add 12. Keep `products.barcode` as the primary one for compatibility.
- **Scales and weighed goods:** a price-embedded barcode format (prefix + item code + price/weight) decoded by a small, configurable parser. Quantities are already fractional (`REAL`).
- **Variants:** size/colour already exist (variants, per-version stock). Retail adds a grid entry screen.
- **Stock taking:** count sheets, "counted vs expected" adjustments posted as `stock_movements` with reason `count`, audited.
- **Promotions:** multi-buy and price-list rules, as extra pricing rules in the existing pricing module.
- **Expiry for food (optional):** can reuse the lots mechanism below, switched on per item.

## 4. Pharmacy pack
Everything in Retail's barcode list applies, plus the pieces below. These are *record-keeping and sales-control features*, not compliance guarantees.

### 4.1 Lots (batches)
- New tables (additive migration): `lots(id, product_id, lot_no, expiry_date, received_at, supplier, unit_cost_minor, note)` and a `lot_id` on stock movements (nullable, so shops without the pack are unaffected).
- Stock on hand per item stays the sum of movements; per lot it is the sum of that lot's movements. Receiving a purchase asks for lot number and expiry per line when the pack is on and the item is marked "tracked by lot".
- Invariant to test: for every lot-tracked item, sum of lot balances equals the item's balance (add this to "check my data").

### 4.2 Expiry and FEFO
- **FEFO** (first expiry, first out): when a lot-tracked item is sold, the engine proposes allocation from the lot with the nearest expiry that still has stock; the cashier may override with a reason (audited). Allocation happens inside the same transaction as the sale and writes one movement per lot, so a refund can return stock to the same lot.
- **Expired stock:** a setting chooses *block* (cannot be sold, override needs the manager PIN and is audited) or *warn*. Default for the pack: block.
- **Alerts:** "expires within N days" and "already expired" lists, on a report and the owner view; an "expired stock write-off" action creating a movement with reason `expired` and an audit line.
- Dates are shop-local calendar dates (use the existing `dates` module, never raw UTC), compared against the injected clock.

### 4.3 Prescription records (design question, scope to be agreed)
What a shop must record depends on the country and is not known to Tillbase. The engine can only offer a **configurable record**, not a rule set:
- `prescription_records(id, sale_id, customer_id, prescriber, patient_name, reference, notes, created_at)` attached to a sale, plus a per-item flag "needs a record before sale" (block or warn, configurable).
- Optional per-item "register" flag: items on it also write a **register entry** (`register_entries`: date, item, lot, qty in/out, balance, sale or receipt ref, person), append-only like the audit log (update/delete triggers refuse).
- Which items go on a register, what fields are required, and how long records are kept is the owner's setting, not Tillbase's decision. Tillbase does not ship lists of controlled substances.
- Privacy: this is health-related personal data. Stored locally only; excluded from the owner view and from tunnel access by default; included in backups (so backups must be treated as sensitive); readable only by roles given a new `prescriptions.view` permission.

### 4.4 Explicitly out of scope
Medicine databases, interaction or substitute suggestions, dosage advice, e-prescription or insurer connections, tax or regulatory reporting formats, and any statement of legal compliance.

## 3b. Retail phase 1 (built)
Migration v28 adds: extra barcodes per item or version (`product_barcodes`, unique across all code columns), `products.sold_by_weight` (price per kg/g/lb/oz/l/ml, weight to the gram, scale text parsed by `parseScaleReading`, `weighItem` API), and stock counts (`stock_counts`, `stock_count_lines`: a frozen expected quantity, counted quantities, posting creates one "stock count" movement per difference). API methods: `listItemBarcodes`, `addItemBarcode`, `removeItemBarcode`, `setSoldByWeight`, `weighItem`, `createStockCount`, `listStockCounts`, `getStockCount`, `recordStockCount`, `clearStockCountLine`, `postStockCount`, `cancelStockCount`, `stockCountSheetText`, `printStockCountSheet`. Permissions reuse `sell`, `products.manage`, `stock.adjust`. Not built: scale hardware (serial/USB), price-embedded barcodes, search by extra code (exact scan only), counts of ingredients, screens (W2). Threat model: [security/retail.md](security/retail.md).

## 4b. Installments pack
Selling goods (appliances, phones, bikes, cars, furniture) for an advance plus scheduled dues, with a configurable late-fee policy, receipts, reminders, guarantor, a repossession record and a per-customer ledger. It is built on the existing khata ledger (`customer_ledger`, account `credit`), adds agreement, dues, payment, fee and event tables (all additive, integer minor units), and engine hooks only in checkout and refunds. It makes no legal, tax, interest or consumer-credit claims; the owner writes the terms text. Phase 1 (plans, schedule, payments, dues list, receipt, late-fee policy) is built; see [INSTALLMENTS.md](INSTALLMENTS.md) and [security/installments.md](security/installments.md).

## 5. How a pack plugs in
Keep it boring and testable:
1. **Pack flag** in `settings` (`packs.lots`, `packs.prescriptions`, ...), set in setup, owner-changeable, audited.
2. **Additive migrations** only. Pack tables exist for everyone but are empty and unused when the pack is off; nullable columns on existing tables. Every migration gets a fixture test (existing rows survive).
3. **Engine hooks** in `SaleService.checkout`, `RefundService`, `PurchaseService.receive`: a small `Allocator` / `Guard` interface (`beforeLine`, `afterLine`) that is a no-op when the pack is off. Hooks run inside the existing transaction; if a guard refuses, nothing is written.
4. **API additions** in `shared/api.ts` per pack (lots, expiry lists, prescription records), permissions enforced in `handlers.ts`, each change audited.
5. **Screens** are W2's, shown only when the pack is on.
6. **Reports:** expiry report, lot movement history, register report; CSV export of each.
7. **Tests:** FEFO allocation, refund back to the right lot, blocked expired sale, lot balance invariant, migration fixtures, pack-off equals today's behaviour (the existing suite must pass unchanged with all packs off).

## 6. Suggested order
1. Multiple barcodes per item (Retail, small).
2. Lots + expiry on receiving, expiry report, no sale blocking yet (record only).
3. FEFO allocation and block/warn on expired.
4. Stock-taking sheets.
5. Installments (see INSTALLMENTS.md section 14 for its own order; independent of lots, so it can start any time).
6. Prescription record and register (only after the scope question in 4.3 is answered for the first real pharmacy customer, with someone who knows that country's rules).

## 7. Open questions
- Which countries first? The answer decides the record fields in 4.3.
- Does a lot carry its own selling price (some shops reprice old stock)?
- Sold-by-strip vs box (one product, two units): a unit-conversion feature that Retail also wants; do it before lots?
- Returns of expired stock to suppliers: a purchase-return document, not built today.
