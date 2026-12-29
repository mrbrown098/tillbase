# Developing Tillbase

Read this before changing anything. It is short on purpose.

## Layout

```
packages/core      @tillbase/core: all business logic and the SQLite schema. No UI, no Electron.
packages/desktop   @tillbase/desktop: Electron app
  electron/        main process: handlers.ts (the API), main.ts, preload.ts
  shared/api.ts    the TillbaseApi interface and the `channels` list
  renderer/src/    React screens (one file per screen)
```

Data flow: a screen calls `api.something()` -> preload -> IPC -> `createHandlers` in `electron/handlers.ts` -> a service in `@tillbase/core`. Handlers check permissions and open-shift rules; services hold the rules about money and stock.

## Rules that must not be broken

1. **Money is an integer in minor units** (paisa, cents). Tax rates are basis points (1800 = 18%). Never use floating point for money. Quantities and `avg_cost` are REAL by design.
2. **Migrations are append-only.** Add a new entry at the end of `packages/core/src/migrations.ts` with the next version number. Never edit or reorder an old one. Add a test that upgrades a database from the previous version with real data.
3. **Stock is a log.** Never overwrite a quantity. Write a `stock_movements` row (with `value_minor` for cost). Voids reverse the original movements exactly.
4. **Sales go through `SaleService.checkout`.** Anything that sells (orders, future features) calls it so stock, cost of goods and profit stay correct.
5. **Permissions are enforced in `handlers.ts`**, never only in the UI. New permissions go in `permissions.ts`. Owner-only things (profit, payroll, settings, staff) stay owner-only.
6. **A new API method needs three edits:** the method in `TillbaseApi` and the name in `channels` (both in `shared/api.ts`), and the implementation in `handlers.ts`. Forgetting `channels` means the screen cannot call it.
7. **Be honest in the UI.** If a number may be wrong (missing cost, estimated wages) the screen must say so. Do not claim tax-authority approval.
8. **Services throw `Error` with a plain message safe to show a cashier.**
9. Prefer plain, kind wording on screens: this is used by shop and restaurant staff, not accountants.
10. **Hidden system products.** `products.is_system = 1` marks a product the app makes for itself (today only the "Delivery fee" line on a sale). It must never appear in a list, search, barcode lookup, stock or low-stock view, CSV export or import match, or best-sellers, and it must not raise the "item has no cost" warning. Any new query over `products` that people see or match against needs `is_system = 0`; the delivery-fee test in `packages/core/test/orders.test.ts` checks each place, so extend it when you add one.
11. **Split bills share their table.** Orders made by `splitItems` carry `split_from`; the one-open-order-per-table rule treats orders from the same split chain as one family. Splitting never changes a price or removes an item, and a delivery charge stays on the original bill.
12. **Customer balances come from a ledger.** `customers.points` and `customers.wallet_minor` are never written by code: database triggers add up `customer_ledger` rows, and the ledger cannot be updated or deleted. Change a balance only with `postLedger` (in `customers.ts`) inside the transaction that needs it, and fix mistakes with a correcting row. A voided sale reverses its own rows (`reverseSaleLedger`). Points discount only the food lines (never a hidden system line such as the delivery fee) and are shared across lines with `allocateDiscount` before tax; the till screen uses the same function from `@tillbase/core/discount`. Wallet money is a `payments` row with method `other` and label `wallet`. Spend totals are for the owner only: `customerHistory` returns `null` unless the user has `customers.view_spend`.
13. **Khata is a ledger account, not a payment.** What a customer owes is the sum of their `account = 'credit'` rows in `customer_ledger` (positive = owes the shop). Never store it. A sale on account puts `sales.on_account_minor` on the sale and a `credit_sale` row on the ledger; it is income, but it is **not** a `payments` row, so it never reaches `paid_minor`, the drawer, or the by-method totals. Repayments (`repay`) and write-offs go through `CustomerService`; a cash repayment is also a cash-in on the open shift (done in the handler, in one transaction). Voids reverse the account rows with `reverseSaleLedger`. Anything that adds up money received must keep ignoring `on_account_minor`; anything that adds up income already includes it.
14. **Printing never blocks a sale.** `escpos.ts` (core) only turns text and pictures into bytes: it has no network and no Electron, and its golden-byte tests are the reference. Sending (TCP port 9100, 3-second timeout) and decoding the shop logo live in `electron/printing.ts`. A `print*` API method **never throws for printer trouble**: it returns `{status: "printed"}`, `{status: "no_printer"}` (none set up: the screen uses `window.print()`) or `{status: "failed", message}` (plain words, shown with "Print again"). The printer address is stored under `printer.*` keys in the `settings` table by `PrinterConfigService`, not in `ShopSettings`. Paper size follows `receiptWidth` (32 = 58 mm, 48 = 80 mm). Text is sent in the PC437 code page: accents are dropped and unknown characters print as `?` (see `encodeText`). The renderer uses `usePrinting()` in `printing.tsx` for every print button.
15. **The business profile only decides what is shown.** `business.ts` (core) holds the profiles (retail, restaurant, fast food, pharmacy, custom), the country list and `BusinessProfileService`, which keeps its answers under `business.*` keys in the `settings` table (no migration). A profile hides menu parts (`optionalModules`), offers certain order types and picks the Home buttons; it never grants or removes a permission (`can()` and `authorize()` still decide) and never deletes data. An installation with no `business.status` key is **`legacy`**: it is never sent through the wizard and keeps showing everything. The first-run wizard (`Onboarding.tsx`) creates the owner with `beginOnboarding` (owner + `in_progress` in one transaction), saves every step as it goes, and resumes at the saved step after an interruption; step numbers are stored, so never renumber `STEP`. Be honest in a profile: `available` lists only what is built and tested, `notYet` lists the rest (the pharmacy profile must never claim batches, expiry, prescriptions or a controlled-medicine register; a test checks this). Never suggest or assume a tax rate or a tax-authority approval: the owner types the rate. The business-day cutoff and time zone are only stored for now (reports still use the computer's calendar day), and the screens say so.
16. **Payment methods and repeated checkouts.** `payments.method` is `cash`, `card`, `bank_transfer` or `other` (migration v10). A bank transfer is money received but never cash in the drawer, so it never changes a shift's expected cash; it cannot give change, and its optional `reference` (a transaction number, at most 80 characters) is kept on the payment. `SalePaymentMethod` lists all four; `PaymentMethod` is the older three-way type that screens may still use. Every screen that rings up a sale should send a `requestId` (a new UUID for each attempt, not each click): `SaleService.checkout` returns the sale already saved under that id instead of selling again, and a unique index on `sales.request_id` backs this up in the database.
17. **Refunds are their own records.** A refund (`refunds`, `refund_items`, migration v11) is dated when it is made and never edits the sale, its shift or its stock movements; the tables cannot be updated or deleted. Manager or owner (`refund` permission), a reason is required, and it needs an open shift. Amounts are shared out by `cumulative()` in `refunds.ts`, so several part-refunds of a line add up to the line exactly. With `restock` the stock comes back at the cost it was sold at, read from the line's own movements (`stock_movements.sale_item_id`; sales from before v11 are linked only when they are simple, otherwise restock is refused). Cash refunds take money from the **open** drawer as a cash movement (`ref_type = 'refund'`); other methods are only recorded. **A closed shift never changes**: refunds and voids made later land in the shift open at that time, and `ShiftService.summary` of a closed shift keeps counting a sale voided after the shift closed. A sale that has a refund cannot be voided, and sales paid with khata, wallet or points cannot be part-refunded (void them). Profit and loss takes refunds off the day they were made; the cost of goods comes off only when restocked.
18. **The audit log is append-only.** `audit_log` (migration v12) records who did what: voids, refunds, discounts, price and stock changes, staff and role changes, PIN resets, settings, shift close and cash movements, backup restore and failed sign-ins. UPDATE, DELETE and `INSERT OR REPLACE` are blocked by triggers (REPLACE skips delete triggers, so each protected table also has a `*_no_replace` trigger). Handlers write the entry in the same transaction as the action, so a failed action leaves no entry and a repeated checkout request is noted once. Secrets never go in: `redact()` hides any detail key that looks like a PIN, hash, salt, token or password. A restore replaces the database file, so its entry is parked in `<db>.audit-pending.json` and written on the next start (`flushPendingAudit`). Reading it needs `audit.view` (owner only). New audited actions: call `note(...)` inside the handler's transaction.
19. **The day-close report is computed in the core.** `DayCloseService.report(date)` (`day-close.ts`, `dayCloseReport` in the API, `reports.view`) gives every figure for a business day; screens must not add anything up. A sale belongs to the day it was rung. A sale voided later is taken off the day it was voided (`earlierSaleVoids`, in `netTakingsMinor`), so a day that has been looked at never changes. A refund belongs to the day it was made. A shift belongs to the day it was opened, and a closed shift's figures stay frozen (rule 17). Received money is by method after change and refunds. Profit is filled only for users with `finance.view`. Day bounds come from `dates.ts` (`dayStartISO`/`dayEndISO`), so the business-day cutoff in #41 applies without changes here.
20. **Two ways to reach a receipt printer (spike).** `PrinterConfig.transport` is `network` (TCP 9100, as before) or `system` (a printer installed on this computer, chosen by name; `listSystemPrinters` lists them from Electron). `sendToSystemPrinter` in `electron/printing.ts` sends the same ESC/POS bytes with no dialog: Windows through a PowerShell RAW spooler job (printer name and file in environment variables, never in the script), macOS and Linux through `lp -o raw`. The printer queue must accept raw data (a Generic / Text Only queue or the maker's ESC/POS driver); a driver that only draws pages will print the command bytes as text. Paper size still comes from `receiptWidth` (48 = 80 mm, 32 = 58 mm). Status: unit-tested with a fake runner, and the Linux path was run against a fake `lp`; **the Windows script and real printers have not been tested.** Silent printing of a drawn page (HTML) for drivers without raw support is not built.
21. **The catalogue is general.** Migration v13 adds nested categories, `products.sell_type` / `has_variants` / `available` / `attributes_json`, option groups and values, variants and item templates; every default means "as before", so old items sell unchanged. Services live in `packages/core/src/catalog/`. An item asks its own option groups first, then those of its category and the categories above it. A variant carries its full price; its axis combination is unique per item (case and spacing ignored, stored as `axis_key`) and every variant of an item differs along the same axes. `has_variants` is kept true exactly while an item has an active variant. SKUs and barcodes are unique across variants and checked against items. Bulk price edits and price grids always preview exactly what they apply (the grid preview runs the real work and rolls it back), and apply all or nothing. Every catalogue change is one audit entry written in the same transaction (`catalog.*` actions) and needs `products.manage`; reading needs only a signed-in user. Tests and fixtures use clearly synthetic names ("Item A", "Size S"); never put a real customer's products, brand or prices in the code or the tests.
22. **Prices come from `quote()`.** `packages/core/src/pricing/quote.ts` is pure (no database, clock or randomness). Stages: base or variant price, options (signed price changes, with quantities), discount (amount, or percent in basis points rounded half up), tax on the net (exclusive, as checkout already works), rounding (`round(qty * unitPrice)`). Failures throw `QuoteError` whose message starts with a contract code (`OPTION_MAX: ...`); `quoteIssues()` returns all of them. Callers load the catalogue facts into a `QuoteContext` and pass them in; the caller never supplies a price.
23. **Checkout never trusts a price from the page.** `SaleService.checkout` works every line out with `quote()` from the live catalogue (variant, options, tax). `CartLine.unitPriceMinor` is only the price the screen showed: if it differs the sale is refused with `PRICE_MISMATCH` and nothing is saved. To sell at another price on purpose a line carries `priceOverride {unitPriceMinor, reason}`; the handler requires the `price.override` permission (manager and owner), a reason is required, and one `price.override` audit entry is written. `allowPriceOverride` and `trustedPrices` are set by the app only (the handler builds the input field by field, so a page cannot send them); `trustedPrices` is for the app's own code (an order being paid, a delivery charge) and needs no reason. Each sale line stores `variant_id`, `variant_name`, `options_json` and `pricing_json` (what was quoted and what it sold at); lines from before v14 have none and are never rewritten. Open order items keep the same four columns; an order is priced from the catalogue when paid, as before, with flat add-ons charged on top.
24. **Choices can use stock (migration v16).** An option value may link an ingredient with a quantity and a mode: `add` (uses more), `remove` (uses less of what the recipe uses, never below zero) or `replace` (uses less of one ingredient and more of another). `useWithOptions` (`catalog/consumption.ts`) turns the recipe plus the chosen options into the one list of stock uses that checkout writes as `stock_movements` (with `sale_item_id`), costs as cost of goods and snapshots on the line (`options_json[].stock`, per unit). Refunds and voids reverse exactly those movements, pro rata. A choice without a link uses nothing. A sale that lacks an ingredient is refused as a whole, the same as for recipes.

## Running things

```bash
npm install
npm run rebuild:node       # native SQLite build for Node (needed before tests)
npm test                   # core + desktop tests
npm run typecheck
npm run build -w @tillbase/core   # the desktop package reads core from dist/, rebuild after changing core
npm run app                # prepare SQLite for Electron, build everything, open the app
```

`better-sqlite3` is a native module. Since version 13 it ships one prebuilt Node-API binary per system and CPU (`prebuilds/`), which plain Node and every Electron version load as it is, so nothing has to be built or switched between running the app and running tests. `npm run rebuild -w @tillbase/desktop` (also run by `npm run app`) just confirms that file is there; only on a system without a shipped binary does it fall back to downloading or compiling one. The Electron program file itself is downloaded by `npm install` (from Electron 42 on, by `scripts/ensure-electron.mjs`).

## Testing standard

- Every core rule gets a vitest test. For anything with money, compute the expected numbers by hand in a comment and assert them, instead of copying the code's output.
- Handler tests (`packages/desktop/test`) cover permissions and the API.
- For screens, drive the real app with Playwright's Electron support under `xvfb-run` and check what the user sees. Set `TILLBASE_DB` to a throwaway file. Keep e2e scripts outside the repo unless you add a proper test folder.
- Do not claim something works unless it ran.

## Git workflow

- One feature per branch, `feature/<short-name>`, branched from the latest `main`. Never push to `main`.
- Small commits with a clear message. Open a pull request into `main`; the owner reviews and merges.
- **Avoid conflicts:** these files are touched by almost every feature, so keep edits there small and additive (append, do not reorder): `migrations.ts`, `core/src/index.ts`, `shared/api.ts`, `handlers.ts`, `App.tsx`, `styles.css`, `README.md`, `docs/ROADMAP.md`. Put new logic in a new file.
- Rebase on `main` before you open the pull request, and rerun the tests after.
- If two people need the same migration number, the second one renumbers after the first merges.

## Where things are

| Area | Core | Screen |
|---|---|---|
| Selling | `sales.ts`, `receipt.ts` | `Checkout.tsx`, `Sales.tsx` |
| Orders, add-ons, kitchen, delivery fee, split bills | `orders.ts` | `Orders.tsx`, `Kitchen.tsx` |
| Customers, loyalty points, wallet | `customers.ts`, `discount.ts` | `Customers.tsx`, `CustomerPicker.tsx`, `loyalty.ts` |
| Direct thermal printing, cash drawer | `escpos.ts`, `printer.ts` | `printing.tsx`, `PrinterSettings.tsx` (sender and logo: `electron/printing.ts`) |
| First-run setup, business profile | `business.ts` | `Onboarding.tsx`, `BusinessProfileSettings.tsx` (menu: `App.tsx`, buttons: `Home.tsx`) |
| Pay screen (several payments) | `sales.ts` | `Checkout.tsx` (`PayModal`), `payments.ts` |
| Products, recipes, stock | `products.ts`, `recipes.ts`, `inventory.ts` | `Products.tsx` |
| Purchases, expenses | `purchases.ts`, `expenses.ts` | `Purchases.tsx`, `Costs.tsx` |
| Wages | `labour.ts` | `Team.tsx` |
| Profit and loss | `finance.ts` | `Money.tsx` |
| Staff, shifts | `users.ts`, `shifts.ts`, `permissions.ts` | `Staff.tsx`, `Shift.tsx`, `Login.tsx` |
| CSV | `csv.ts`, `product-csv.ts` | `ImportExport.tsx` (native dialogs in `electron/files.ts`) |
| Backups | `backup.ts` | `main.ts` |
| Deployment modes (proposal, not built) | n/a | see `docs/DEPLOYMENT-MODES.md` |

## Test-only switches

`TILLBASE_DB=/path/file.sqlite` points the app at a throwaway database. `TILLBASE_TEST_CSV_OPEN` and
`TILLBASE_TEST_CSV_SAVE` skip the native CSV file windows so an automated run can use the screen; they are
read only by the main process and ignored in a packaged app.

## Known gaps worth fixing (from the project audit)

- `stock_movements` has no index on `ref_id` or `created_at`: voids and the wastage report will slow down with years of data (add one in a new migration).
- Business days: `dates.ts` (core) holds one calendar (time zone + cut-off hour, set from the business profile at start-up and whenever it is saved). Every report range, "today", daily chart bucket and accountant export goes through `localDate`, `dayStartISO` and `dayEndISO`: a range is `start of the first day <= time < start of the day after the last`. Stored timestamps stay UTC and are never rewritten; daylight-saving days are 23 or 25 hours. Dates typed into `expenses.spent_on` and attendance days are business days too. Changing the time zone or cut-off re-files past sales under the new days (the sales themselves do not change).
- A fresh install defaults to USD and never asks for a currency.
- Backups are stored next to the database only.
