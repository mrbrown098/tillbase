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

## Limits

* Stock quantities, recipes, option groups and option values are not in this file.
* A variant shares the item's stock; its cost is stored but reports use the item's cost.
* Files over 12 MB (about 45,000 items with variants) are refused; split them. See `scripts/bench-catalog.mjs` for timings.
