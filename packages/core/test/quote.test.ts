import { describe, expect, it } from "vitest";
import { QUOTE_ERROR_CODES, QuoteError, quote, quoteIssues, type QuoteContext, type QuoteRequest } from "../src/index.js";

const ctx = (over: Partial<QuoteContext> = {}): QuoteContext => ({
  item: { id: "p1", name: "Item A", kind: "product", active: true, available: true, hasVariants: false, basePriceMinor: 1_000, taxRateBp: 1_000 },
  variants: [],
  groups: [],
  ...over,
});
const sizeGroup = (over: Record<string, unknown> = {}) => ({
  id: "g-size", name: "Size", mode: "single" as const, required: true, minSelect: 1, maxSelect: 1,
  values: [
    { id: "v-s", name: "Small", priceDeltaMinor: 0, active: true, available: true },
    { id: "v-l", name: "Large", priceDeltaMinor: 250, active: true, available: true },
  ],
  ...over,
});
const extras = (over: Record<string, unknown> = {}) => ({
  id: "g-extra", name: "Extras", mode: "multiple" as const, required: false, minSelect: 0, maxSelect: 3,
  values: [
    { id: "x-a", name: "Extra A", priceDeltaMinor: 100, active: true, available: true },
    { id: "x-b", name: "Extra B", priceDeltaMinor: 75, active: true, available: true },
    { id: "x-off", name: "Extra Off", priceDeltaMinor: 10, active: true, available: false },
    { id: "x-old", name: "Extra Old", priceDeltaMinor: 10, active: false, available: true },
    { id: "x-less", name: "Less", priceDeltaMinor: -50, active: true, available: true },
  ],
  ...over,
});
const req = (over: Partial<QuoteRequest> = {}): QuoteRequest => ({ variantId: null, qty: 1, selections: [], ...over });
const codeOf = (c: QuoteContext, r: QuoteRequest) => {
  try {
    quote(c, r);
  } catch (e) {
    expect(e).toBeInstanceOf(QuoteError);
    return (e as QuoteError).code;
  }
  return null;
};

describe("quote stages", () => {
  it("prices a plain item: base, tax, total", () => {
    const q = quote(ctx(), req({ qty: 2 }));
    expect(q).toMatchObject({ unitBaseMinor: 1_000, optionsPerUnitMinor: 0, unitPriceMinor: 1_000, grossMinor: 2_000, discountMinor: 0, netMinor: 2_000, taxMinor: 200, totalMinor: 2_200, variantId: null });
    expect(q.breakdown.map((b) => [b.kind, b.amountMinor])).toEqual([["base", 1_000], ["tax", 200]]);
  });

  it("uses the variant's price instead of the item's", () => {
    const c = ctx({ item: { ...ctx().item, hasVariants: true }, variants: [{ id: "var1", name: "S", priceMinor: 1_400, active: true, available: true }] });
    const q = quote(c, req({ variantId: "var1" }));
    expect(q).toMatchObject({ unitBaseMinor: 1_400, variantId: "var1", totalMinor: 1_540 });
    expect(q.breakdown[0]).toEqual({ kind: "variant", label: "Item A (S)", amountMinor: 1_400 });
  });

  it("adds option price changes, including negative ones and quantities, per unit", () => {
    const c = ctx({ groups: [sizeGroup(), extras()] });
    const q = quote(c, req({ qty: 2, selections: [{ groupId: "g-size", valueId: "v-l" }, { groupId: "g-extra", valueId: "x-a", qty: 2 }, { groupId: "g-extra", valueId: "x-less" }] }));
    expect(q.optionsPerUnitMinor).toBe(250 + 200 - 50);
    expect(q.unitPriceMinor).toBe(1_400);
    expect(q.grossMinor).toBe(2_800);
    expect(q.breakdown.filter((b) => b.kind === "option").map((b) => [b.label, b.amountMinor])).toEqual([["Size: Large", 250], ["Extras: Extra A x 2", 200], ["Extras: Less", -50]]);
  });

  it("takes a discount off before tax, by amount or by percent, and rounds half up", () => {
    const base = ctx();
    expect(quote(base, req({ discount: { kind: "amount", amountMinor: 300 } }))).toMatchObject({ grossMinor: 1_000, discountMinor: 300, netMinor: 700, taxMinor: 70, totalMinor: 770 });
    expect(quote(base, req({ discount: { kind: "percent", basisPoints: 1_250 } }))).toMatchObject({ discountMinor: 125, netMinor: 875, taxMinor: 88, totalMinor: 963 }); // tax 87.5 rounds up
    const odd = ctx({ item: { ...base.item, basePriceMinor: 333 } });
    expect(quote(odd, req({ discount: { kind: "percent", basisPoints: 1_500 } })).discountMinor).toBe(50); // 49.95
    expect(quote(base, req({ discount: { kind: "percent", basisPoints: 10_000 } })).totalMinor).toBe(0);
    expect(quote(base, req({ discount: { kind: "amount", amountMinor: 0 } })).breakdown.some((b) => b.kind === "discount")).toBe(false);
  });

  it("rounds the line like checkout does for fractional quantities", () => {
    const c = ctx({ item: { ...ctx().item, basePriceMinor: 999, taxRateBp: 0 } });
    expect(quote(c, req({ qty: 0.333 })).grossMinor).toBe(Math.round(0.333 * 999));
    expect(quote(c, req({ qty: 1.5 })).grossMinor).toBe(1_499); // 1498.5 rounds up
  });
});

describe("quote errors use the contract codes", () => {
  it("refuses items that cannot be sold", () => {
    const base = ctx();
    expect(codeOf(ctx({ item: { ...base.item, active: false } }), req())).toBe("PRODUCT_INACTIVE");
    expect(codeOf(ctx({ item: { ...base.item, available: false } }), req())).toBe("ITEM_NOT_AVAILABLE");
    expect(codeOf(ctx({ item: { ...base.item, kind: "ingredient" } }), req())).toBe("NOT_SELLABLE");
  });

  it("checks the quantity", () => {
    for (const qty of [0, -1, NaN, Infinity]) expect(codeOf(ctx(), req({ qty })), String(qty)).toBe("INVALID_QTY");
  });

  it("checks variants", () => {
    const withV = ctx({ item: { ...ctx().item, hasVariants: true }, variants: [
      { id: "ok", name: "S", priceMinor: 1, active: true, available: true },
      { id: "old", name: "M", priceMinor: 1, active: false, available: true },
      { id: "out", name: "L", priceMinor: 1, active: true, available: false },
    ] });
    expect(codeOf(withV, req())).toBe("VARIANT_REQUIRED");
    expect(codeOf(withV, req({ variantId: "other-items-variant" }))).toBe("VARIANT_NOT_FOUND");
    expect(codeOf(withV, req({ variantId: "old" }))).toBe("VARIANT_INACTIVE");
    expect(codeOf(withV, req({ variantId: "out" }))).toBe("VARIANT_NOT_AVAILABLE");
    expect(codeOf(withV, req({ variantId: "ok" }))).toBeNull();
    expect(codeOf(ctx(), req({ variantId: "ok" }))).toBe("VARIANT_NOT_ALLOWED");
  });

  it("checks required, minimum, maximum, unknown, archived, unavailable and duplicate options", () => {
    const c = ctx({ groups: [sizeGroup(), extras({ minSelect: 0 })] });
    const size = { groupId: "g-size", valueId: "v-s" };
    expect(codeOf(c, req())).toBe("OPTION_REQUIRED");
    expect(codeOf(c, req({ selections: [size, { groupId: "g-size", valueId: "v-l" }] }))).toBe("OPTION_MAX");
    expect(codeOf(c, req({ selections: [size, { groupId: "g-extra", valueId: "x-a", qty: 4 }] }))).toBe("OPTION_MAX");
    expect(codeOf(c, req({ selections: [size, { groupId: "nope", valueId: "x" }] }))).toBe("OPTION_GROUP_NOT_ALLOWED");
    expect(codeOf(c, req({ selections: [size, { groupId: "g-extra", valueId: "nope" }] }))).toBe("OPTION_NOT_FOUND");
    expect(codeOf(c, req({ selections: [size, { groupId: "g-size", valueId: "x-a" }] }))).toBe("OPTION_NOT_FOUND"); // a value of another group
    expect(codeOf(c, req({ selections: [size, { groupId: "g-extra", valueId: "x-old" }] }))).toBe("OPTION_INACTIVE");
    expect(codeOf(c, req({ selections: [size, { groupId: "g-extra", valueId: "x-off" }] }))).toBe("OPTION_UNAVAILABLE");
    expect(codeOf(c, req({ selections: [size, { groupId: "g-extra", valueId: "x-a" }, { groupId: "g-extra", valueId: "x-a" }] }))).toBe("OPTION_DUPLICATE");
    for (const qty of [0, -1, 1.5, NaN]) expect(codeOf(c, req({ selections: [size, { groupId: "g-extra", valueId: "x-a", qty }] })), String(qty)).toBe("OPTION_QTY");
    expect(codeOf(c, req({ selections: [{ ...size, qty: 2 }] }))).toBe("OPTION_QTY"); // pick-one cannot have a quantity
    const min2 = ctx({ groups: [extras({ required: true, minSelect: 2 })] });
    expect(codeOf(min2, req({ selections: [{ groupId: "g-extra", valueId: "x-a" }] }))).toBe("OPTION_MIN");
    expect(codeOf(min2, req({ selections: [{ groupId: "g-extra", valueId: "x-a", qty: 2 }] }))).toBeNull(); // a quantity counts toward the minimum
  });

  it("checks discounts and negative prices", () => {
    expect(codeOf(ctx(), req({ discount: { kind: "amount", amountMinor: 1_001 } }))).toBe("DISCOUNT_TOO_LARGE");
    for (const d of [{ kind: "amount", amountMinor: -1 }, { kind: "amount", amountMinor: 1.5 }, { kind: "percent", basisPoints: 10_001 }, { kind: "percent", basisPoints: -1 }, { kind: "bogus" }]) {
      expect(codeOf(ctx(), req({ discount: d as never })), JSON.stringify(d)).toBe("INVALID_DISCOUNT");
    }
    const cheap = ctx({ item: { ...ctx().item, basePriceMinor: 20 }, groups: [extras()] });
    expect(codeOf(cheap, req({ selections: [{ groupId: "g-extra", valueId: "x-less" }] }))).toBe("NEGATIVE_PRICE");
  });

  it("reports every problem together and puts the code first in the message", () => {
    const c = ctx({ groups: [sizeGroup()] });
    const issues = quoteIssues(c, req({ qty: 0, variantId: "x" }));
    expect(issues.map((i) => i.code)).toEqual(["INVALID_QTY", "VARIANT_NOT_ALLOWED", "OPTION_REQUIRED"]);
    expect(issues[2]).toMatchObject({ groupId: "g-size" });
    expect(() => quote(c, req({ qty: 0 }))).toThrow(/^INVALID_QTY: /);
    expect(quoteIssues(ctx(), req())).toEqual([]);
  });

  it("only uses codes from the contract list", () => {
    const all = [codeOf(ctx(), req({ qty: 0 })), codeOf(ctx({ groups: [sizeGroup()] }), req())];
    for (const c of all) expect(QUOTE_ERROR_CODES as readonly string[]).toContain(c);
  });
});

describe("quote properties", () => {
  // A small seeded generator so a failure can be reproduced.
  const rng = (seed: number) => () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);

  function randomCase(r: () => number) {
    const int = (n: number) => Math.floor(r() * n);
    const hasVariants = r() < 0.5;
    const variants = hasVariants ? Array.from({ length: 1 + int(4) }, (_, i) => ({ id: `var${i}`, name: `V${i}`, priceMinor: 100 + int(200_000), active: true, available: true })) : [];
    const groups = Array.from({ length: int(4) }, (_, gi) => {
      const multiple = r() < 0.6;
      const values = Array.from({ length: 1 + int(5) }, (_, vi) => ({ id: `g${gi}v${vi}`, name: `Choice ${vi}`, priceDeltaMinor: int(900) - 200, active: true, available: true }));
      const required = r() < 0.4;
      return { id: `g${gi}`, name: `Group ${gi}`, mode: multiple ? ("multiple" as const) : ("single" as const), required, minSelect: required ? 1 : 0, maxSelect: multiple ? (r() < 0.5 ? null : 1 + int(4)) : 1, values };
    });
    const c: QuoteContext = {
      item: { id: "p", name: "Item", kind: "product", active: true, available: true, hasVariants, basePriceMinor: 5_000 + int(500_000), taxRateBp: [0, 500, 1_000, 1_750, 2_500][int(5)]! },
      variants, groups,
    };
    const selections: QuoteRequest["selections"] = [];
    for (const g of groups) {
      const max = g.maxSelect ?? 3;
      const n = Math.min(g.values.length, g.required ? 1 + int(max) : int(max + 1));
      for (const v of g.values.slice(0, n)) selections.push({ groupId: g.id, valueId: v.id });
    }
    const rq: QuoteRequest = {
      variantId: hasVariants ? variants[int(variants.length)]!.id : null,
      qty: r() < 0.7 ? 1 + int(20) : Math.round((0.1 + r() * 5) * 1000) / 1000,
      selections,
      discount: r() < 0.5 ? null : r() < 0.5 ? { kind: "percent", basisPoints: int(10_001) } : { kind: "amount", amountMinor: 0 },
    };
    return { c, rq };
  }

  it("1500 random valid requests: the parts always add up, nothing is fractional or negative, order does not matter", () => {
    const r = rng(20260101);
    let priced = 0;
    for (let i = 0; i < 1_500; i++) {
      const { c, rq } = randomCase(r);
      let q;
      try {
        q = quote(c, rq);
      } catch (e) {
        // the generator can make a negative-price combination; that must be the only reason
        expect((e as QuoteError).code, `case ${i}: ${(e as Error).message}`).toBe("NEGATIVE_PRICE");
        continue;
      }
      priced++;
      for (const n of [q.unitBaseMinor, q.unitPriceMinor, q.grossMinor, q.discountMinor, q.netMinor, q.taxMinor, q.totalMinor]) expect(Number.isInteger(n), `case ${i}`).toBe(true);
      expect(q.grossMinor).toBeGreaterThanOrEqual(0);
      expect(q.discountMinor).toBeGreaterThanOrEqual(0);
      expect(q.discountMinor).toBeLessThanOrEqual(q.grossMinor);
      expect(q.netMinor).toBe(q.grossMinor - q.discountMinor);
      expect(q.totalMinor).toBe(q.netMinor + q.taxMinor);
      expect(q.unitPriceMinor).toBe(q.unitBaseMinor + q.optionsPerUnitMinor);
      expect(q.grossMinor).toBe(Math.round(q.qty * q.unitPriceMinor));
      expect(Math.abs(q.taxMinor - (q.netMinor * q.taxRateBp) / 10_000)).toBeLessThanOrEqual(0.5);
      // the per-unit lines of the explanation add up to the unit price; the rest reaches the total
      const perUnit = q.breakdown.filter((b) => b.kind === "base" || b.kind === "variant" || b.kind === "option").reduce((s, b) => s + b.amountMinor, 0);
      expect(perUnit).toBe(q.unitPriceMinor);
      const rest = q.breakdown.filter((b) => b.kind === "discount" || b.kind === "tax").reduce((s, b) => s + b.amountMinor, 0);
      expect(q.grossMinor + rest).toBe(q.totalMinor);
      // the same request in any order of selections gives the same answer (apart from the order of the explanation lines)
      const shuffled = quote(c, { ...rq, selections: [...rq.selections].reverse() });
      expect({ ...shuffled, breakdown: [] }).toEqual({ ...q, breakdown: [] });
      expect(quoteIssues(c, rq)).toEqual([]);
    }
    expect(priced).toBeGreaterThan(1_000);
  });

  it("is deterministic and never changes its input", () => {
    const r = rng(7);
    for (let i = 0; i < 200; i++) {
      const { c, rq } = randomCase(r);
      const a = JSON.stringify([c, rq]);
      let first: unknown, second: unknown;
      try { first = quote(c, rq); } catch (e) { first = (e as Error).message; }
      try { second = quote(c, rq); } catch (e) { second = (e as Error).message; }
      expect(second).toEqual(first);
      expect(JSON.stringify([c, rq])).toBe(a);
    }
  });

  it("a bigger discount never costs the customer more, and a higher base price never costs less", () => {
    const r = rng(99);
    for (let i = 0; i < 300; i++) {
      const { c, rq } = randomCase(r);
      const bps = [0, 500, 2_500, 5_000, 10_000];
      let last = Infinity;
      try {
        for (const b of bps) {
          const t = quote(c, { ...rq, discount: { kind: "percent", basisPoints: b } }).totalMinor;
          expect(t).toBeLessThanOrEqual(last);
          last = t;
        }
        const dearer = { ...c, item: { ...c.item, basePriceMinor: c.item.basePriceMinor + 1_000 }, variants: c.variants.map((v) => ({ ...v, priceMinor: v.priceMinor + 1_000 })) };
        expect(quote(dearer, { ...rq, discount: null }).totalMinor).toBeGreaterThanOrEqual(quote(c, { ...rq, discount: null }).totalMinor);
      } catch (e) {
        expect((e as QuoteError).code).toBe("NEGATIVE_PRICE");
      }
    }
  });
});
