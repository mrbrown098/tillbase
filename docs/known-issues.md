# Known issues and limits (backend)

Things found while building the owner phone view, stock per version, the benchmark and the setup scripts. Each one says what it is, who it affects and what would fix it. Nothing here loses money or data. Dates are when it was written down (2026-12-09).

## Bugs and rough edges

1. **A few records still use the real clock instead of the injected one.** Everything the app writes with a time now follows the one clock it is given (the same one that decides what is on sale): sales, voids, orders (including the day's order token), shifts and cash movements, refunds, stock, purchases, supplier orders, the audit log, customer records and the credit/points/wallet ledger, expenses, labour (clock in and out, advances, payroll), items, users, the day close's "generated at", and the phone view's audit lines. What is left: a backup's "last copy" time, the receipt's "Printed" line when no time is passed, and the unsent-audit file the app parks if a write fails.
   - *Effect:* in production nothing (the clock is the real time). In tests, a frozen clock now gives a predictable day everywhere.
   - *Fix, if wanted:* pass the clock to `BackupManager` and `receipt` as well.
2. **A tunnel makes every phone look like one client.** Behind a tunnel or proxy all requests arrive from `127.0.0.1`, so the per-client lock-out of the phone view is shared: someone guessing wrong codes can lock the owner out for up to 15 minutes. They cannot get in this way. `X-Forwarded-For` is deliberately not trusted, because without knowing the proxy a caller could choose its own address.
   - *Fix, if wanted:* an owner setting "trust this proxy" that reads the forwarded address only when the connection comes from the proxy.
3. **`PurchaseService.record` builds a `VariantStockService` for every line** (`purchases.ts`, inside the loop). It is cheap (no I/O in the constructor) but pointless. *Fix:* create it once before the loop.
4. **The phone view's built-in page divides amounts by 100.** It now shows the shop's currency code, but a currency without two decimals (JPY, KWD) would be shown wrongly, as elsewhere in the app. It is a stand-in until the portal build exists.
5. **No settings screen for the phone view yet.** The API now has everything it needs (status with `listening`, `problem` and `urls`, `createOwnerPairing`, `revokeOwnerDevice`); the screen is renderer work. `docs/owner-view.md` describes the intended wording.

## Documented limits (by design for now)

- **Stock per version:** moving stock between versions is two adjustments; the CSV carries no per-version stock; items with recipes cannot keep stock per version.
- **Phone view:** plain HTTP (no TLS of its own), read only, one process (the server stops when the app closes).
- **First-run script:** network (TCP 9100) printers only; the hidden PIN prompt relies on an undocumented readline internal.
- **Private menu script:** makes no backup before `--apply` (the app's own import does).
- **Benchmark:** one machine, one run, cash payments only; compare runs on the same machine.

## Environment notes (not product bugs)

- A stop-time check complained that `feature/demo-seed-fastfood` had "no remote branch". The branch was on the remote; only the local tracking reference was missing. Setting upstream cleared it.
- GitHub's GraphQL API is blocked in these sessions, so `gh pr ready` and `gh pr view` fail with 403; the REST routes (`.../ccr/ready_for_review`) work.
