# Known issues and limits (backend)

Things found while building the owner phone view, stock per version, the benchmark and the setup scripts. Each one says what it is, who it affects and what would fix it. Nothing here loses money or data. Dates are when it was written down (2026-12-09).

## Bugs and rough edges

1. **Some records still use the real clock instead of the injected one.** The money path now follows the one clock the app is given (the same one that decides what is on sale): sales and voids, orders, shifts and cash movements, refunds, stock adjustments, purchases and supplier-order receiving. Still on the real clock: the audit log, the customer credit ledger, expenses, labour (clock in and out), item created/updated times and user records.
   - *Effect:* in production nothing (both are the real time). In tests, a frozen clock now gives a predictable trading day, but a test that also writes an expense or reads the audit log sees real time there.
   - *Fix:* give those services the same optional clock argument (`SaleService`, `ShiftService`, `RefundService`, `PurchaseService`, `InventoryService`, `PurchaseOrderService` already have it). Mechanical, one service at a time.
2. **Behind a tunnel, one stranger can still block new phone sign-ins for 5 minutes.** Each phone now has its own lock-out (tunnel mode reads the tunnel's `X-Forwarded-For`, only when the owner set a tunnel host and only from this computer), but the extra limit of 30 wrong tries across all phones is shared, so someone guessing can pause new sign-ins and pairing for 5 minutes. Phones already signed in keep working and nobody gets in by guessing.
   - *Fix, if wanted:* a separate shared limit for tunnel traffic, or a cool-down per network instead of one for everyone.
3. **`PurchaseService.record` builds a `VariantStockService` for every line** (`purchases.ts`, inside the loop). It is cheap (no I/O in the constructor) but pointless. *Fix:* create it once before the loop.
4. **The phone view's built-in page divides amounts by 100.** It now shows the shop's currency code, but a currency without two decimals (JPY, KWD) would be shown wrongly, as elsewhere in the app. It is a stand-in until the portal build exists.
5. **No settings screen for the phone view yet.** The API now has everything it needs (status with `listening`, `problem` and `urls`, `createOwnerPairing`, `revokeOwnerDevice`); the screen is renderer work. `docs/owner-view.md` describes the intended wording.

## Documented limits (by design for now)

- **Stock per version:** moving stock between versions is two adjustments; the catalogue CSV carries per-version stock only in its optional `version_stock` column; items with recipes cannot keep stock per version.
- **Phone view:** plain HTTP (no TLS of its own), read only, one process (the server stops when the app closes).
- **First-run script:** network (TCP 9100) printers only; the hidden PIN prompt relies on an undocumented readline internal.
- **Private menu script:** makes no backup before `--apply` (the app's own import does).
- **Benchmark:** one machine, one run, cash payments only; compare runs on the same machine.

## Environment notes (not product bugs)

- A stop-time check complained that `feature/demo-seed-fastfood` had "no remote branch". The branch was on the remote; only the local tracking reference was missing. Setting upstream cleared it.
- GitHub's GraphQL API is blocked in these sessions, so `gh pr ready` and `gh pr view` fail with 403; the REST routes (`.../ccr/ready_for_review`) work.
