import { describe, expect, it } from "vitest";
import { QUOTE_ERROR_CODES as CORE_CODES } from "@tillbase/core";
import { QUOTE_ERROR_CODES, errorCodeOf } from "../shared/api";

describe("catalogue contract", () => {
  it("reads the error code from the start of a message and nothing else", () => {
    for (const code of QUOTE_ERROR_CODES) expect(errorCodeOf(`${code}: something readable`)).toBe(code);
    expect(errorCodeOf("PRICE_MISMATCH: expected 100, got 90")).toBe("PRICE_MISMATCH");
    expect(errorCodeOf("Not enough stock for Item A")).toBeNull();
    expect(errorCodeOf("NOT_A_REAL_CODE: x")).toBeNull();
    expect(errorCodeOf("Something PRICE_MISMATCH: later")).toBeNull();
  });

  it("lists exactly the codes the core can throw", () => {
    expect([...QUOTE_ERROR_CODES]).toEqual([...CORE_CODES]);
  });

  it("has no duplicate codes", () => {
    expect(new Set(QUOTE_ERROR_CODES).size).toBe(QUOTE_ERROR_CODES.length);
  });
});
