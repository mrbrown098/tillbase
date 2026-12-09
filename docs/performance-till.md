# Till performance: checkout and lookup

`scripts/bench-pos.mjs` measures the till on a busy day: 500 items (two thirds keep stock, half carry tax, all
with a barcode and SKU) and 1,000 sales in one day of 1 to 4 lines each, paid in cash. It uses the real core services on a
throw-away database, synthetic names only, and does not touch the network.

    npm run build -w @tillbase/core
    node scripts/bench-pos.mjs                 # 500 items, 1000 sales
    node scripts/bench-pos.mjs 500 1000 50     # third number: p95 checkout budget in ms (default 50)

It exits with 1 if the 95th-percentile checkout is over the budget.

## Result (Linux container, Node 22, better-sqlite3, one run)

| Measure (ms)                        | mean | p95  |
|-------------------------------------|-----:|-----:|
| checkout, all 1,000 sales           | 1.14 | 1.52 |
| checkout, first 100 sales           | 0.97 | 1.53 |
| checkout, last 100 sales            | 1.22 | 1.37 |
| search by name, before / after sales| 0.16 / 0.18 | 0.20 / 0.31 |
| barcode lookup, before / after sales| 0.04 / 0.02 | 0.04 / 0.03 |
| POS catalogue, one call             | 2.4  |  -   |
| sales summary for the day           | 3.8  |  -   |
| day close report                    | 3.2  |  -   |
| low stock list                      | 1.0  |  -   |

Checkout time does not grow through the day (first and last hundred are the same), the slowest single sale was 23 ms
(a one-off), and one till can ring about 870 sales per second, far beyond a real counter. Absolute numbers depend on the
machine; compare runs on the same machine.
