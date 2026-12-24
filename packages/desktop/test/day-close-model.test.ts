import { describe, expect, it } from "vitest";
import { methodRows, stepDay, validDay, varianceWords } from "../renderer/src/day-close-model";

const money = (m: number) => `Rs ${(m / 100).toFixed(2)}`;

describe("day close model", () => {
  it("lists the four ways in a fixed order", () => {
    expect(methodRows({ cash: 1, card: 2, bank_transfer: 3, other: 4 }).map((r) => [r.label, r.minor])).toEqual([["Cash", 1], ["Card", 2], ["Bank transfer", 3], ["Other", 4]]);
  });
  it("says short, over, exact or not counted", () => {
    expect(varianceWords(null, money)).toEqual({ text: "Not counted yet", tone: "none" });
    expect(varianceWords(0, money)).toEqual({ text: "Exact", tone: "good" });
    expect(varianceWords(-500, money)).toEqual({ text: "Short by Rs 5.00", tone: "bad" });
    expect(varianceWords(250, money)).toEqual({ text: "Over by Rs 2.50", tone: "bad" });
  });
  it("only accepts real calendar days", () => {
    expect(validDay("2026-12-23")).toBe("2026-12-23");
    expect(validDay("2026-02-30")).toBeNull();
    expect(validDay("23/12/2026")).toBeNull();
    expect(validDay("")).toBeNull();
  });
  it("steps a day at a time but never past today", () => {
    expect(stepDay("2026-12-23", -1, "2026-12-23")).toBe("2026-12-22");
    expect(stepDay("2026-12-31", 1, "2027-01-05")).toBe("2027-01-01");
    expect(stepDay("2026-12-23", 1, "2026-12-23")).toBe("2026-12-23");
  });
});
