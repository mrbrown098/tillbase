# Bundles (deals)

A bundle is an ordinary sellable item (`products.is_bundle = 1`) with one fixed price, made of **slots**. Each slot has a name, a quantity (how many of the chosen component one bundle contains) and one or more **choices** (a component item, or a variant of one). A choice may carry an upcharge (a paid upgrade) and one choice per slot may be the default.

## Pricing
- `quote()` prices the bundle once: `unit = bundle price + upcharges of the choices picked`. Components are never charged on top of that.
- Upcharges are per bundle, not multiplied by the slot quantity. The bundle's normal option groups still work and add their price changes.
- A slot left out of the request gets its default choice; a slot with no default and no pick fails with `BUNDLE_SLOT_REQUIRED`.
- Tax: one rate per bundle in this release. Every component must have the bundle's tax rate; saving a bundle with a mixed rate fails with `BUNDLE_MIXED_TAX`, and the quote checks it again in case a rate was changed later.

## Errors
`BUNDLE_SLOT_REQUIRED`, `BUNDLE_SLOT_NOT_FOUND`, `BUNDLE_SLOT_DUPLICATE`, `BUNDLE_CHOICE_NOT_FOUND`, `BUNDLE_CHOICE_UNAVAILABLE` (component inactive or sold out), `BUNDLE_MIXED_TAX`.

## What a sale keeps
`sale_item_components` snapshots, per bundle line: slot name, component name and variant, qty per bundle, total qty, upcharge, net, tax and cost. Net and tax of the line are shared over the components by list price x qty (largest remainder, so the parts add up exactly to the line). Stock movements and cost of goods come from the components and are tied to the bundle's sale line, so a refund (full or partial quantity) returns the components pro rata, and a void returns them all.

## Limits
A bundle has no variants and cannot contain a bundle. Duplicating an item does not copy bundle slots. Catalogue CSV does not carry bundles. Per-component tax rates are not supported yet.
