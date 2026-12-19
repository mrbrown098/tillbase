# Catalogue CSV (version 2)

One file for the whole catalogue: items, their variants and their categories. It replaces nothing: the older
menu-item file (`docs/csv-import-export.md`) still works for plain items and stock counts.

## The shape: one row per sellable thing

* An item **without** variants is one row.
* An item **with** variants is one row per variant. Every row repeats the item's name; the item-level columns
  (category, sell type, unit, tax, track stock) are read from the first row and the other rows may leave them blank.
  If a later row gives a different value, that row is rejected.
* All rows of one item must be the same kind: all with options or all without.

## Columns

Headings are matched loosely (case, spaces and `(units)` do not matter). Unknown columns are ignored with a warning.

| Column | Meaning |
|---|---|
| `item_id` | Optional. Matches an existing item exactly (and lets you rename it). Exports always include it. |
| `item` | Item name. Without `item_id`, an existing item with the same name (any case) is updated; otherwise one is created. Required. |
| `category` | `Group` or `Group > Subgroup` (up to 4 levels). Missing categories are created. Category names are unique across the shop. |
| `sell_type` | `standard`, `made_to_order` or `service`. |
| `unit` | Stock unit (pcs, kg...). |
| `tax_percent` | `18`, `18%`, `7.5`. |
| `track_stock` | yes/no. New items default to yes (as in the older file). Stock counts are not part of this file. |
| `option1_name`, `option1_value` ... up to `option6_*` | What makes the variant different, for example `Size` / `S`. Leave empty for an item with no variants. |
| `sku`, `barcode` | Of the item (no variants) or of the variant. Must be unused everywhere. |
| `price` | Selling price. Required for new rows. On an existing row, blank keeps the current price. |
| `cost` | Cost price. Blank keeps the current one (0 for new rows). |
| `active`, `available` | yes/no. `active` no = archived. `available` no = sold out for now. |
| `version_stock` | **Optional.** The stock level of this version, for an item that keeps stock per version (`docs/variant-stock.md`). See "Stock per version" below. Not in an ordinary export. |

Money uses a dot as the decimal point, or a comma in semicolon-separated files. Existing variants are found by their
option names and values (case does not matter). On an existing row a blank cell means "leave as it is".

## Preview, import, undo

1. **Preview** runs exactly the same code as the import inside a transaction and rolls it back. It lists each row as
   `create`, `update`, `unchanged`, `skipped` or `error`, with the row number (the header is row 1) and column of every
   error. The import then does what the preview showed.
2. **Import** is allowed only for a file and choices that were previewed, once per preview. It first takes an
   automatic backup; if the backup fails nothing is imported. Then everything is saved in **one transaction**.
   By default one bad row means nothing is saved ("abort"); the "skip bad rows" choice saves the good rows. A skipped
   row leaves nothing behind (no half-made item or category). "Update existing" off leaves existing items alone.
3. **Undo** puts the catalogue back as it was before the **last** import (`menu_import_batches` records every item,
   variant and category it created or changed, before and after). It is all or nothing and is refused, with the reason,
   when something has happened since that undoing would lose: a created item or variant was sold, put on an order,
   stocked or given option groups, or anything the import changed was edited afterwards. A created category that is in
   use now is kept. Only imports that saved something can be undone, newest first, and the backup name is on the record.

Permissions: all of this needs `products.manage`. Each import and each undo is one audit entry.

## Stock per version (optional column `version_stock`)

For an item that already keeps stock per version, the file can carry each version's stock level. Nothing changes unless you use it.

* **Export:** ask for it (`exportCatalogCsv({ versionStock: true })`) and the file gets a last column `version_stock`: the stock of each version of an item that keeps stock per version, blank on every other row. An ordinary export has no such column.
* **Import:** a number in `version_stock` (zero or more; a decimal comma in semicolon files) **sets** that version's stock to that number. The difference is booked as one stock adjustment (reason "csv import") for that version. A blank cell, or a file without the column, leaves stock alone. A file exported with the column and imported unchanged changes nothing.
* **Refused, in the row:** a value that is not a number or is below zero; a value on a row with no version; a value for an item that does not keep stock per version yet (switch it on for the item first, so its current stock is shared out knowingly). A version created by the same file can be given its first stock if its item already keeps stock per version.
* **Preview** shows these as `update` rows and counts them in `stockChanged`; it writes nothing. An abort (one bad row) books no stock at all.
* **Undo:** the stock adjustments carry the import's id, so "undo last import" puts each version back with a reversing adjustment (and says how many: `stockRestored`). It is refused, with the reason, if that version's stock has moved since the import (a sale, a delivery, a count), because putting it back would undo that. Moves on other versions do not block it. An import that changed only stock can be undone too. The reversal is valued at the item's current average cost.
* **Permissions and audit:** as for the rest of the file (`products.manage`); the import and undo audit lines say how many versions had stock set or put back.

## Limits

* Stock quantities (other than the optional per-version column above), recipes, option groups and option values are not in this file.
* A variant shares the item's stock; its cost is stored but reports use the item's cost.
* Files over 12 MB (about 45,000 items with variants) are refused; split them. See `scripts/bench-catalog.mjs` for timings.
