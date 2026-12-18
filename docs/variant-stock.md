# Stock per version, and stock for deals

## Stock per version (size, flavour)
By default all versions of an item share one stock, exactly as before. For an item that sells its own stock (tracked, no recipe) an owner or manager can switch it on (`enableVariantStock`, permission `stock.adjust`, audited as `stock.variant`):

- every stock movement then names its version (`stock_movements.variant_id`, migration v20; items never switched on have no such rows);
- a sale of a version needs that version's stock, checked across the whole cart (two lines of the same version are added up); the message names it ("Not enough stock for Item A (S) ...");
- the item's own stock is the sum of its versions, so reports, low stock and stock value are unchanged;
- refunds and voids put stock back into the same version (pro rata, same cost);
- `adjustStock` and `recordPurchase` must say which version (`variantId`), and refuse a version for an item that does not keep stock per version;
- turning it on gives each version a share of the stock the item has now; whatever is not given stays "unassigned" (visible, not sellable) and the item's total does not change; turning it off puts everything back into one stock;
- the average cost stays per item, so cost of goods is the same whichever version is sold;
- `posCatalog` returns `variantStock` and each version's `stock` (null when the item shares one stock).

An item made from a recipe cannot keep stock per version (its ingredients have no versions).

## Stock for deals
A deal item itself holds no stock. Selling a deal takes stock from each chosen part: the part's own recipe ingredients, or the part itself in the version the choice names when that part keeps stock per version. The sale snapshots the parts (`sale_item_components`), the stock check covers the whole cart, a partial refund returns the parts pro rata, and a void returns them all.

## Limits
Stock transfers between versions are made with two adjustments. The catalogue CSV carries per-version stock only through its optional `version_stock` column (`docs/catalog-csv.md`); the older menu-item CSV does not.

## Receiving a supplier order

A supplier-order line for an item that keeps stock per version is marked `variantStock: true`. When it is received, each line says how much of each version arrived:

```
receivePurchaseOrder(orderId, { lines: [{ lineId, qty: 10, versions: [{ variantId: "<S>", qty: 6 }, { variantId: "<L>", qty: 4 }] }] })
```

- `versions` is required for such a line and must add up to `qty`; each version may be listed once and must belong to the item. For any other item it is refused.
- The line's cost (`costMinor`, or quantity times the agreed price) is shared between the versions in proportion to quantity, in whole minor units, the last version taking the remainder so the parts add up to the line exactly. Average cost stays per item.
- Partial deliveries are split one by one. A delivery with any bad line books nothing.
- `PurchaseOrderService.receiveAll(orderId, { versions: { [lineId]: [...] } })` takes the same split per line.
