# Retail phase 1: threat model

Scope: extra barcodes, items sold by weight and scale input, stock counts (migration v28). No legal, tax or weights-and-measures compliance claim is made. Whether a particular scale may be used for trade is the owner's responsibility under local rules.

| # | Threat | Control |
|---|--------|---------|
| 1 | One barcode on two items, so the till sells the wrong thing | A code is unique across `products.barcode`, `variants.barcode` and `product_barcodes`, enforced by triggers in every direction (insert and update), not only by the service. |
| 2 | Hostile or garbled scanner input (control characters, huge strings) | Codes are trimmed, at most 64 chars, no control characters; max 20 extra codes per item; lookups are exact-match with bound parameters (no SQL or LIKE injection). |
| 3 | Wrong money from a weight | Price is integer minor units per unit; total = round(qty × price) exactly as the sale engine computes it; qty is limited to 3 decimals for weighed items by the sale engine itself, so a client cannot send a finer weight; zero, negative, unstable ("US") and absurd (> 100,000) weights refused; mass vs volume mismatch refused. |
| 4 | A client sending its own total for a weighed line | Totals are always recomputed in the sale engine from the catalogue price; the `weighItem` call sells nothing. |
| 5 | A cashier "adjusts" stock through a count to hide theft | Counts need `stock.adjust` (manager and up). Create, post and cancel are audited, with expected, counted and adjusted quantities in the audit detail; each adjustment is an append-only `stock movement` with reason "stock count" linked to the sheet, which shows as shrinkage in loss reports. A posted or cancelled count is locked by triggers and nothing is deleted. |
| 6 | Posting undoes sales made during the count | The adjustment is counted − expected-at-sheet-time, not counted − current, so sales since the sheet was made stay. Limitation: a count is only exact if items are counted around the time the sheet was made. |
| 7 | Double posting | Posting needs status `open`, changes it to `posted` in the same transaction. |
| 8 | Huge sheets used to stall the app | At most 5,000 lines; counts by category are supported. |
| 9 | Per-line count edits are not audited individually | Stated limitation: line entries keep who and when (`counted_by`, `counted_at`) and are frozen when posted; only the final adjustments are audited. |

Scale input is parsed from text that a station or the renderer passes in; the app does not open serial ports in this phase, so it has not been tried on any specific scale model.
