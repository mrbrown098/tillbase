import { afterEach, describe, expect, it } from "vitest";
import { formatClock, formatDateTime, greetingFor, isoDay, periods, shiftDay, todayRange } from "../renderer/src/format";
import { setBusinessCalendar } from "../renderer/src/shop-clock";

// Karachi is UTC+5 all year. 2026-12-17T20:30Z is 01:30 on 18 December there.
const lateNight = new Date("2026-12-17T20:30:00Z");
const afternoon = new Date("2026-12-18T10:00:00Z"); // 15:00 in Karachi

afterEach(() => setBusinessCalendar({}));

describe("renderer business day", () => {
  it("uses the shop's zone, not the computer's, for today", () => {
    setBusinessCalendar({ timeZone: "Asia/Karachi", cutoffHour: 0 });
    expect(isoDay(lateNight)).toBe("2026-12-18");
    expect(todayRange(lateNight)).toEqual({ from: "2026-12-17T19:00:00.000Z", to: "2026-12-18T19:00:00.000Z" });
  });

  it("keeps the small hours in the previous business day when there is a cut-off", () => {
    setBusinessCalendar({ timeZone: "Asia/Karachi", cutoffHour: 4 });
    expect(isoDay(lateNight)).toBe("2026-12-17");
    expect(todayRange(lateNight)).toEqual({ from: "2026-12-16T23:00:00.000Z", to: "2026-12-17T23:00:00.000Z" });
    expect(isoDay(afternoon)).toBe("2026-12-18");
  });

  it("builds report periods from the business day", () => {
    setBusinessCalendar({ timeZone: "Asia/Karachi", cutoffHour: 4 });
    expect(periods.today(lateNight)).toEqual({ from: "2026-12-17", to: "2026-12-17" });
    expect(periods.yesterday(lateNight)).toEqual({ from: "2026-12-16", to: "2026-12-16" });
    expect(periods.week(lateNight)).toEqual({ from: "2026-12-11", to: "2026-12-17" });
    expect(periods.month(lateNight)).toEqual({ from: "2026-12-01", to: "2026-12-17" });
    expect(periods.lastMonth(lateNight)).toEqual({ from: "2026-11-01", to: "2026-11-30" });
  });

  it("handles month and year edges", () => {
    setBusinessCalendar({ timeZone: "Asia/Karachi", cutoffHour: 0 });
    const jan = new Date("2027-01-02T10:00:00Z");
    expect(periods.lastMonth(jan)).toEqual({ from: "2026-12-01", to: "2026-12-31" });
    expect(shiftDay("2027-03-01", -1)).toBe("2027-02-28");
  });

  it("shows times and greetings on the shop's clock", () => {
    setBusinessCalendar({ timeZone: "Asia/Karachi", cutoffHour: 4 });
    expect(greetingFor(lateNight)).toBe("Good morning");
    expect(greetingFor(afternoon)).toBe("Good afternoon");
    expect(formatClock(afternoon.toISOString(), "en-GB")).toBe("15:00");
    expect(formatDateTime(lateNight.toISOString(), "en-GB")).toContain("18 Dec 2026");
    setBusinessCalendar({ timeZone: "America/New_York", cutoffHour: 0 });
    expect(formatClock(afternoon.toISOString(), "en-GB")).toBe("05:00");
    expect(greetingFor(afternoon)).toBe("Good morning");
  });
});
