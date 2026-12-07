import { describe, expect, it } from "vitest";
import type { PosCategory, PosItem, PosOptionGroup, Quote } from "../shared/api";
import { quoteMessage } from "../renderer/src/pos/errors";
import {
  allQuoted, canAddValue, categoryAndDescendants, describeLine, filterItems, findByCode, groupRule, matchesQuery, needsSelection,
  quoteSignature, selectionKey, soldOutState, stillNeeded, toCheckoutLine, totalsFromQuotes, unitsInCart, windowRange, type CartLine,
} from "../renderer/src/pos/model";

// Synthetic items only.
const item = (o: Partial<PosItem> & { id: string; name: string }): PosItem => ({
  categoryId: null, sellType: "standard", unit: "pc", sku: null, barcode: null, priceMinor: 1000, taxRateBp: 0, available: true, unavailableReason: null,
  trackStock: false, stock: 0, hasVariants: false, variants: [], optionGroups: [], bundle: null, ...o,
});
const group = (o: Partial<PosOptionGroup> & { id: string }): PosOptionGroup => ({ name: "Extras", mode: "multiple", required: false, minSelect: 0, maxSelect: null, values: [], ...o });
const quote = (o: Partial<Quote> = {}): Quote => ({
  productId: "p", variantId: null, qty: 1, unitBaseMinor: 1000, optionsPerUnitMinor: 0, unitPriceMinor: 1000, grossMinor: 1000, discountMinor: 0,
  netMinor: 1000, taxRateBp: 0, taxMinor: 0, totalMinor: 1000, breakdown: [], components: [], ...o,
});
const line = (o: Partial<CartLine> & { key: string; item: PosItem }): CartLine => ({
  variantId: null, options: [], components: [], qty: 1, discountMinor: 0, quote: null, quoteFor: null, quoteError: null, ...o,
});

describe("selection keys", () => {
  it("are the same for the same choices in any order, and differ when a choice differs", () => {
    const a = selectionKey("p", "v", [{ groupId: "g", valueId: "1" }, { groupId: "g", valueId: "2" }], []);
    const b = selectionKey("p", "v", [{ groupId: "g", valueId: "2" }, { groupId: "g", valueId: "1" }], []);
    expect(a).toBe(b);
    expect(selectionKey("p", "v", [{ groupId: "g", valueId: "1" }], [])).not.toBe(a);
    expect(selectionKey("p", "w", [], [])).not.toBe(selectionKey("p", "v", [], []));
    expect(selectionKey("p", null, [], [{ slotId: "s", choiceId: "c" }])).not.toBe(selectionKey("p", null, [], []));
  });
});

describe("sold out and when to open the sheet", () => {
  it("shows the backend's reason, or out of stock for a plain item at zero", () => {
    expect(soldOutState(item({ id: "1", name: "A" }))).toEqual({ out: false, reason: null });
    expect(soldOutState(item({ id: "1", name: "A", available: false, unavailableReason: "is sold out for today" }))).toEqual({ out: true, reason: "Is sold out for today" });
    expect(soldOutState(item({ id: "1", name: "A", available: false }))).toEqual({ out: true, reason: "Sold out" });
    expect(soldOutState(item({ id: "1", name: "A", trackStock: true, stock: 0 }))).toEqual({ out: true, reason: "Out of stock" });
    expect(soldOutState(item({ id: "1", name: "A", trackStock: true, stock: 3 })).out).toBe(false);
  });
  it("needs the sheet only when there is something to choose", () => {
    expect(needsSelection(item({ id: "1", name: "A" }))).toBe(false);
    expect(needsSelection(item({ id: "1", name: "A", hasVariants: true }))).toBe(true);
    expect(needsSelection(item({ id: "1", name: "A", optionGroups: [group({ id: "g" })] }))).toBe(true);
    expect(needsSelection(item({ id: "1", name: "A", bundle: { slots: [] } }))).toBe(true);
  });
});

describe("option group rules in words", () => {
  it("describes single, multiple, required, min and max", () => {
    expect(groupRule(group({ id: "g", mode: "single", required: true }))).toBe("Required · choose 1");
    expect(groupRule(group({ id: "g", mode: "single" }))).toBe("Optional · choose 1");
    expect(groupRule(group({ id: "g", maxSelect: 3 }))).toBe("Optional · up to 3");
    expect(groupRule(group({ id: "g", minSelect: 2, maxSelect: 2 }))).toBe("Required · choose 2");
    expect(groupRule(group({ id: "g", minSelect: 1, maxSelect: 3 }))).toBe("Required · choose 1 to 3");
    expect(groupRule(group({ id: "g", required: true }))).toBe("Required · at least 1");
    expect(groupRule(group({ id: "g" }))).toBe("Optional");
  });
  it("counts what a group still needs and when the maximum is reached", () => {
    const g = group({ id: "g", minSelect: 2, maxSelect: 3 });
    expect(stillNeeded(g, [])).toBe(2);
    expect(stillNeeded(g, [{ groupId: "g", valueId: "a" }])).toBe(1);
    expect(stillNeeded(g, [{ groupId: "g", valueId: "a" }, { groupId: "g", valueId: "b" }])).toBe(0);
    expect(stillNeeded(group({ id: "r", required: true }), [])).toBe(1);
    expect(stillNeeded(group({ id: "o" }), [])).toBe(0);
    expect(canAddValue(g, [{ groupId: "g", valueId: "a" }, { groupId: "g", valueId: "b" }])).toBe(true);
    expect(canAddValue(g, [{ groupId: "g", valueId: "a" }, { groupId: "g", valueId: "b" }, { groupId: "g", valueId: "c" }])).toBe(false);
    expect(canAddValue(group({ id: "u" }), Array.from({ length: 50 }, (_, i) => ({ groupId: "u", valueId: String(i) })))).toBe(true);
  });
});

describe("the cart takes every amount from the backend's quote", () => {
  const a = item({ id: "a", name: "Item A" });
  const sig = quoteSignature(2, 0);
  it("has no total until every line is quoted for its current quantity", () => {
    const quoted = line({ key: "a", item: a, qty: 2, quote: quote({ grossMinor: 2000, netMinor: 2000, totalMinor: 2000 }), quoteFor: sig });
    expect(totalsFromQuotes([quoted])).toEqual({ subtotal: 2000, discount: 0, tax: 0, total: 2000 });
    expect(totalsFromQuotes([{ ...quoted, qty: 3 }])).toBeNull(); // quantity changed, the quote is stale
    expect(totalsFromQuotes([line({ key: "b", item: a })])).toBeNull();
    expect(totalsFromQuotes([{ ...quoted, quoteError: "x" }])).toBeNull();
    expect(allQuoted([])).toBe(true);
  });
  it("adds up the quotes' own gross, discount, tax and total", () => {
    const l1 = line({ key: "1", item: a, qty: 1, quote: quote({ grossMinor: 1000, discountMinor: 100, netMinor: 900, taxMinor: 90, totalMinor: 990 }), quoteFor: quoteSignature(1, 100), discountMinor: 100 });
    const l2 = line({ key: "2", item: a, qty: 1, quote: quote({ grossMinor: 500, netMinor: 500, totalMinor: 500 }), quoteFor: quoteSignature(1, 0) });
    expect(totalsFromQuotes([l1, l2])).toEqual({ subtotal: 1500, discount: 100, tax: 90, total: 1490 });
  });
  it("sends the quote's unit price as a check, with variant, options and deal picks", () => {
    const l = line({
      key: "k", item: a, qty: 2, variantId: "v", options: [{ groupId: "g", valueId: "1" }], components: [{ slotId: "s", choiceId: "c" }],
      quote: quote({ unitPriceMinor: 1250 }), quoteFor: sig,
    });
    expect(toCheckoutLine(l)).toEqual({
      productId: "a", qty: 2, discountMinor: 0, variantId: "v", options: [{ groupId: "g", valueId: "1" }], components: [{ slotId: "s", choiceId: "c" }], unitPriceMinor: 1250,
    });
    expect(toCheckoutLine(line({ key: "p", item: a }))).toEqual({ productId: "a", qty: 1, discountMinor: 0, variantId: null });
  });
  it("counts units across variants of one product and shows choices by name", () => {
    const pizza = item({
      id: "pz", name: "Round bread", hasVariants: true,
      variants: [{ id: "v1", name: "Large", sku: null, barcode: null, priceMinor: 2000, available: true, unavailableReason: null }],
      optionGroups: [group({ id: "g", name: "Extras", values: [{ id: "x", name: "Extra topping", priceDeltaMinor: 100, available: true }] })],
      bundle: { slots: [{ id: "s", name: "Drink", qty: 1, choices: [{ id: "c", productId: "d", variantId: null, name: "Cold drink", upchargeMinor: 0, isDefault: true, available: true }] }] },
    });
    const l1 = line({ key: "1", item: pizza, variantId: "v1", qty: 2, options: [{ groupId: "g", valueId: "x", qty: 2 }], components: [{ slotId: "s", choiceId: "c" }] });
    const l2 = line({ key: "2", item: pizza, variantId: null, qty: 1 });
    expect(unitsInCart([l1, l2, line({ key: "3", item: a })], "pz")).toBe(3);
    expect(describeLine(l1)).toEqual(["Large", "2 × Extra topping", "Drink: Cold drink"]);
  });
});

describe("finding items", () => {
  const cats: PosCategory[] = [
    { id: "food", name: "Food", parentId: null, sort: 0 },
    { id: "hot", name: "Hot", parentId: "food", sort: 0 },
    { id: "drinks", name: "Drinks", parentId: null, sort: 1 },
  ];
  const items = [
    item({ id: "1", name: "Grilled sandwich", categoryId: "hot", sku: "SND-1" }),
    item({ id: "2", name: "Plain rice", categoryId: "food", barcode: "1234567890123" }),
    item({ id: "3", name: "Lemon soda", categoryId: "drinks", hasVariants: true, variants: [{ id: "v", name: "Large bottle", sku: "LS-L", barcode: "999", priceMinor: 1, available: true, unavailableReason: null }] }),
  ];
  it("searches name, SKU, barcode and variants; every word must match", () => {
    expect(matchesQuery(items[0]!, "grill sand")).toBe(true);
    expect(matchesQuery(items[0]!, "snd-1")).toBe(true);
    expect(matchesQuery(items[2]!, "large bottle")).toBe(true);
    expect(matchesQuery(items[2]!, "lemon rice")).toBe(false);
    expect(matchesQuery(items[1]!, "")).toBe(true);
  });
  it("filters by a category and everything below it", () => {
    expect([...categoryAndDescendants(cats, "food")].sort()).toEqual(["food", "hot"]);
    expect(filterItems(items, cats, "", "food").map((i) => i.id)).toEqual(["1", "2"]);
    expect(filterItems(items, cats, "", "hot").map((i) => i.id)).toEqual(["1"]);
    expect(filterItems(items, cats, "soda", null).map((i) => i.id)).toEqual(["3"]);
    expect(filterItems(items, cats, "soda", "food")).toEqual([]);
  });
  it("finds a scanned code on an item or on a variant", () => {
    expect(findByCode(items, "1234567890123")).toEqual({ item: items[1], variantId: null });
    expect(findByCode(items, "snd-1")).toEqual({ item: items[0], variantId: null });
    expect(findByCode(items, "999")).toEqual({ item: items[2], variantId: "v" });
    expect(findByCode(items, "nope")).toBeNull();
    expect(findByCode(items, "  ")).toBeNull();
  });
});

describe("the windowed list", () => {
  it("draws only the visible rows plus a margin, and never outside the list", () => {
    expect(windowRange({ scrollTop: 0, viewport: 600, rowHeight: 76, count: 5000 })).toEqual({ start: 0, end: 8 + 6 });
    const mid = windowRange({ scrollTop: 76 * 1000, viewport: 600, rowHeight: 76, count: 5000 });
    expect(mid.start).toBe(1000 - 6);
    expect(mid.end - mid.start).toBeLessThan(25);
    expect(windowRange({ scrollTop: 76 * 4999, viewport: 600, rowHeight: 76, count: 5000 }).end).toBe(5000);
    expect(windowRange({ scrollTop: 0, viewport: 600, rowHeight: 76, count: 3 })).toEqual({ start: 0, end: 3 });
    expect(windowRange({ scrollTop: -50, viewport: 0, rowHeight: 76, count: 0 })).toEqual({ start: 0, end: 0 });
  });
});

describe("error codes in plain words", () => {
  it("replaces each code with a sentence a cashier can act on", () => {
    expect(quoteMessage("VARIANT_REQUIRED: Large or small?")).toBe("Choose a size or type first.");
    expect(quoteMessage("OPTION_UNAVAILABLE: Cheese is sold out")).toBe("One of the choices is sold out.");
    expect(quoteMessage("PRICE_MISMATCH: expected 1200")).toMatch(/price changed/i);
    expect(quoteMessage("BUNDLE_MIXED_TAX: x")).toMatch(/different rates/);
    expect(quoteMessage("ITEM_NOT_AVAILABLE: x")).toBe("This item is not available right now.");
  });
  it("keeps the server's own wording for the choices that name a group", () => {
    expect(quoteMessage("OPTION_REQUIRED: Choose a Size")).toBe("Choose a Size");
    expect(quoteMessage("OPTION_MAX: Extras allows at most 3")).toBe("Extras allows at most 3");
  });
  it("passes other errors through, and ignores the remote-call wrapper", () => {
    expect(quoteMessage("Only 2 of Tea in stock")).toBe("Only 2 of Tea in stock");
    expect(quoteMessage("Error invoking remote method 'quoteItem': Error: VARIANT_NOT_FOUND: x")).toBe("That size or type no longer exists. Choose again.");
  });
});
