# Availability

An item or a variant can be sold when none of these switch it off (`unavailableReason` in `packages/core/src/catalog/availability.ts`):

1. **Sold out** (`available = 0`): stays until someone turns it back on. Set with `setSoldOut({ scope: "until_restocked" })` or the item/variant screens.
2. **Sold out today** (`sold_out_on` = today's local date): ends by itself at midnight shop time. `setSoldOut({ scope: "today" })` is the counter's bulk call: up to 500 items or variants, all or nothing, one audit entry.
3. **Schedule** (`availability_rules`): an item with rules can only be sold inside one of them; no rules means always. A rule is days (0 = Sunday), a start and an end time (`HH:MM`; `24:00` is midnight; an end before the start crosses midnight and covers the early hours of the next day). Times are the shop's local time, the machine's time zone.

`quote()` refuses with `ITEM_NOT_AVAILABLE` or `VARIANT_NOT_AVAILABLE`, and the message says why ("is sold out for today", "is only sold Mon-Fri 06:00-11:00"). `NOT_SELLABLE` is now only for ingredients and system items; `VARIANT_UNAVAILABLE` is kept in the code list for old callers but is no longer thrown. A bundle choice whose component is unavailable is unusable (`BUNDLE_CHOICE_UNAVAILABLE`). `posCatalog` returns the effective `available` and an `unavailableReason` for every item, variant and bundle choice.

**Paying an order that was already taken ignores availability**: the kitchen has made it, so a breakfast order started at 10:55 can be paid at 11:05, and an item sold out after it was ordered does not block payment. A new sale or a new item added to an order is checked.

Permissions: `setSoldOut` and `getAvailability` need "sell" (an everyday job at the counter, every change audited as `catalog.availability`); `saveAvailabilityRules` needs "products.manage". The business day for "today" is the local calendar day; a shop that closes after midnight should mark items "until restocked" or use a schedule until the business-day setting is wired in.
