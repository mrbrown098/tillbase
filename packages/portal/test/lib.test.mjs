import assert from "node:assert/strict";
import { test } from "node:test";
import { addDays, canGoForward, cleanCode, dayLabel, formatMinor, groupCode, problemText } from "../src/lib.mjs";

test("money: minor units to two decimals with separators, negatives and a label", () => {
  assert.equal(formatMinor(0), "0.00");
  assert.equal(formatMinor(5), "0.05");
  assert.equal(formatMinor(123456789), "1,234,567.89");
  assert.equal(formatMinor(-250050, "Rs"), "-Rs 2,500.50");
  assert.equal(formatMinor(1000, "  Rs "), "Rs 10.00");
  assert.equal(formatMinor(Number.NaN), "0.00");
});

test("days: calendar arithmetic across month, year and leap day", () => {
  assert.equal(addDays("2026-12-01", -1), "2026-11-30");
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(addDays("2028-03-01", -1), "2028-02-29");
  assert.throws(() => addDays("2026-13-01", 1));
  assert.throws(() => addDays("2026-02-30", 1));
  assert.equal(dayLabel("2026-12-07"), "Mon 7 Dec 2026");
  assert.equal(dayLabel("nonsense"), "");
});

test("the next day is not offered past the shop's today", () => {
  assert.equal(canGoForward("2026-12-06", "2026-12-07"), true);
  assert.equal(canGoForward("2026-12-07", "2026-12-07"), false);
  assert.equal(canGoForward("bad", "2026-12-07"), false);
});

test("pairing code: accepts three ways of typing nine digits, rejects the rest", () => {
  assert.equal(cleanCode("123-456-789"), "123456789");
  assert.equal(cleanCode(" 123 456 789 "), "123456789");
  assert.equal(cleanCode("123456789"), "123456789");
  assert.equal(cleanCode("12345678"), null);
  assert.equal(cleanCode("12345678a"), null);
  assert.equal(groupCode("1234567890123"), "123-456-789");
  assert.equal(groupCode("12a3"), "123");
});

test("problems are said in plain words and never leak a code or detail", () => {
  assert.match(problemText({ code: "DISABLED" }), /switched off/);
  assert.match(problemText({ code: "RATE_LIMITED", retryAfterSec: 61.2 }), /62 seconds/);
  assert.match(problemText({ code: "PAIRING_INVALID" }), /new code/);
  assert.match(problemText({ code: "UNAUTHORIZED" }), /Connect it again/);
  assert.match(problemText({}), /Something went wrong/);
});
