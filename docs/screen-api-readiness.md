# API readiness for the screens (day close, audit log, reports)

For W2. What is ready, what was added, what is still missing. All calls go through `TillbaseApi` (`shared/api.ts`); permissions are enforced in `handlers.ts`.

## Day close
| Call | Permission | Notes |
|---|---|---|
| `dayCloseReport(date)` | `reports.view` | Full figures: sales, discounts, tax, voids, earlier-day voids, refunds, net takings, received by method, on account, cash drawer, each shift, warnings. `profit` is `null` unless the user has `finance.view`. |
| `printDayClose(date)` (new) | `reports.view` | Prints a slip on the receipt printer (58 or 80 mm). Never throws for printer trouble: returns `{status: printed / no_printer / failed}`. No profit lines without `finance.view`. |

Still missing: a list of past days that were closed (a screen can pick any date and call `dayCloseReport`); a "day is locked" state (nothing stops a sale being voided against an old day, it is taken off the day it is voided); a PDF of the day close (the slip is receipt text only).

## Audit log
| Call | Permission | Notes |
|---|---|---|
| `listAudit(query)` | `audit.view` (owner) | Filters: `from`, `to` (dates), `action`, `userId`, plus new `entity`, `entityId`, `search` (words in summary, person or action; `%` and `_` are plain characters). Page with `limit` (max 1000) and `beforeSeq` (the smallest `seq` you already have). Newest first. |
| `auditActions()` (new) | `audit.view` | Distinct action names for a filter dropdown. |

Still missing: CSV export of the trail; a list of people for a "who" filter (use `listStaff` or the `userName` already on each entry); a total count (page until fewer than `limit` come back).

## Reports
`reportCentre(from, to)`, `reportHtml(request)`, `printReport(request)`, `saveReportPdf(request)`, `profitAndLoss(from, to)` and `exportAccounting(from, to)` already exist. Still missing: scheduled or emailed reports; per-version (variant) sales report in the report centre (variant stock is available from `getVariantStock` and the owner view, not as a printable report); a saved "favourite reports" list.
