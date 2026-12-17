import { describe, expect, it } from "vitest";
import type { RefundableSale } from "../shared/api";
import { amountSummary, buildRefund, pickAll, readQty, refundError } from "../renderer/src/refund-model";

const line = (id: string, qty: number, refundedQty: number, lineTotalMinor: number) => ({
  saleItemId: id, productId: `p-${id}`, name: `Sample ${id}`, qty, refundedQty, remainingQty: qty - refundedQty, lineTotalMinor,
  remainingMinor: Math.round((lineTotalMinor * (qty - refundedQty)) / qty),
});
const sale: RefundableSale = { saleId: "s1", receiptNo: "R-1", allowed: true, blockedReason: null, refunds: [], lines: [line("a", 2, 0, 20000), line("b", 1, 0, 5000), line("c", 3, 3, 9000)] };
const form = (picks: Record<string, string>, o: Partial<{ reason: string; method: "cash" | "card" | "bank_transfer" | "other"; reference: string; restock: boolean }> = {}) =>
  ({ picks, reason: "Wrong order", method: "cash" as const, reference: "", restock: true, ...o });

describe("refund model", () => {
  it("reads typed quantities", () => {
    expect(readQty("")).toBe(0);
    expect(readQty(undefined)).toBe(0);
    expect(readQty(" 2 ")).toBe(2);
    expect(readQty("0.5")).toBe(0.5);
    expect(readQty("1.2345")).toBeNull();
    expect(readQty("-1")).toBeNull();
    expect(readQty("1,5")).toBeNull();
    expect(readQty("abc")).toBeNull();
  });

  it("picks only what is left to refund", () => {
    expect(pickAll(sale.lines)).toEqual({ a: "2", b: "1" });
  });

  it("states an exact amount only when every chosen line is refunded in full", () => {
    expect(amountSummary(sale, {})).toEqual({ exactMinor: null, lines: 0 });
    expect(amountSummary(sale, { a: "2", b: "1" })).toEqual({ exactMinor: 25000, lines: 2 });
    expect(amountSummary(sale, { a: "1", b: "1" })).toEqual({ exactMinor: null, lines: 2 });
    expect(amountSummary(sale, { b: "1" })).toEqual({ exactMinor: 5000, lines: 1 });
    expect(amountSummary(sale, { a: "x" }).lines).toBe(0);
  });

  it("builds the request the backend takes", () => {
    const r = buildRefund(sale, form({ a: "1", b: "" }, { reason: "  Wrong order  " }), "req-12345678");
    expect(r).toEqual({ input: { saleId: "s1", lines: [{ saleItemId: "a", qty: 1 }], reason: "Wrong order", restock: true, method: "cash", reference: null, requestId: "req-12345678" } });
  });

  it("keeps a reference only for non-cash methods", () => {
    const cash = buildRefund(sale, form({ a: "1" }, { reference: "TRX1" }), "req-12345678");
    expect(cash).toMatchObject({ input: { reference: null } });
    const bank = buildRefund(sale, form({ a: "1" }, { method: "bank_transfer", reference: " TRX1 " }), "req-12345678");
    expect(bank).toMatchObject({ input: { method: "bank_transfer", reference: "TRX1" } });
  });

  it("says what is wrong in plain words", () => {
    expect(buildRefund(sale, form({}), "r")).toMatchObject({ error: expect.stringMatching(/at least one item/i) });
    expect(buildRefund(sale, form({ a: "3" }), "r")).toMatchObject({ error: expect.stringMatching(/Only 2 of Sample a/) });
    expect(buildRefund(sale, form({ a: "1" }, { reason: "  " }), "r")).toMatchObject({ error: expect.stringMatching(/Say why/) });
    expect(buildRefund(sale, form({ a: "1" }, { reason: "x".repeat(201) }), "r")).toHaveProperty("error");
    expect(buildRefund(sale, form({ a: "1.2.3" }), "r")).toMatchObject({ error: expect.stringMatching(/as a number/) });
    expect(buildRefund(sale, form({ a: "1" }, { method: "card", reference: "r".repeat(81) }), "r")).toHaveProperty("error");
    expect(buildRefund(sale, form({ c: "1" }), "r")).toMatchObject({ error: expect.stringMatching(/Only 0 of Sample c/) });
  });

  it("explains a refused refund", () => {
    expect(refundError("Error invoking remote method 'refundSale': Error: No shift is open")).toMatch(/Open a shift/);
    expect(refundError("Error: You do not have permission to do that")).toMatch(/manager or the owner/);
    expect(refundError("Error: The sale was voided")).toBe("The sale was voided");
  });
});
