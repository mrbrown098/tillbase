import { describe, expect, it } from "vitest";
import type { AuditEntry } from "../shared/api";
import { actionWords, appendPage, detailLines, filterChoices } from "../renderer/src/audit-model";

const entry = (seq: number, over: Partial<AuditEntry> = {}): AuditEntry => ({ seq, at: "2026-12-23T10:00:00.000Z", userId: "u1", userName: "Maryam", action: "sale.void", entity: "sale", entityId: null, summary: "x", detail: null, ...over });

describe("audit model", () => {
  it("turns action codes into labels", () => {
    expect(actionWords("sale.void")).toBe("Sale void");
    expect(actionWords("ownerview.pair")).toBe("Phone view pair");
    expect(actionWords("stock_adjust")).toBe("Stock adjust");
    expect(actionWords("")).toBe("");
  });
  it("flattens details to lines, shows text as text, and stops at a limit", () => {
    expect(detailLines(null)).toEqual([]);
    expect(detailLines({ a: 1, b: { c: "<b>x</b>", d: null }, e: [10, 20] })).toEqual(["a: 1", "b › c: <b>x</b>", "b › d: (none)", "e › 1: 10", "e › 2: 20"]);
    expect(detailLines(Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`k${i}`, i])), 5)).toHaveLength(5);
  });
  it("adds an older page without repeating entries", () => {
    expect(appendPage([entry(5), entry(4)], [entry(4), entry(3)]).map((e) => e.seq)).toEqual([5, 4, 3]);
  });
  it("collects people and actions for the filters", () => {
    const c = filterChoices([entry(2, { userId: "u2", userName: "Usman", action: "login" }), entry(1), entry(0, { userId: null, userName: null })]);
    expect(c.people).toEqual([{ id: "u1", name: "Maryam" }, { id: "u2", name: "Usman" }]);
    expect(c.actions).toEqual(["login", "sale.void"]);
  });
});
