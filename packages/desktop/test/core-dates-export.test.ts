import { afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { dates } from "@tillbase/core";
import { addDays, dayEndISO, dayStartISO, getBusinessCalendar, localDate, setBusinessCalendar, wallClock } from "@tillbase/core/dates";

const here = dirname(fileURLToPath(import.meta.url));
afterEach(() => setBusinessCalendar({ timeZone: "", cutoffHour: 0 }));

describe("@tillbase/core/dates (for the renderer's shop clock)", () => {
  it("is declared in the package exports with its types", () => {
    const pkg = JSON.parse(readFileSync(join(here, "..", "..", "core", "package.json"), "utf8")) as { exports: Record<string, { types: string; default: string }> };
    expect(pkg.exports["./dates"]).toEqual({ types: "./dist/dates.d.ts", default: "./dist/dates.js" });
  });
  it("is the same module the main entry uses: one shop calendar, not two", () => {
    setBusinessCalendar({ timeZone: "Asia/Karachi", cutoffHour: 4 });
    expect(dates.getBusinessCalendar()).toEqual({ timeZone: "Asia/Karachi", cutoffHour: 4 });
    const at = new Date("2026-12-18T22:30:00Z"); // 03:30 on 19 Dec in Karachi: still the 18th's business day with a 4 am cutoff
    expect(localDate(at)).toBe("2026-12-18");
    expect(dates.localDate(at)).toBe("2026-12-18");
    expect(wallClock(at)).toMatchObject({ date: "2026-12-19", hour: 3, minute: 30 });
  });
  it("gives the shop's business day bounds in the shop's zone and counts days", () => {
    setBusinessCalendar({ timeZone: "Asia/Karachi", cutoffHour: 0 });
    expect(dayStartISO("2026-12-18")).toBe("2026-12-17T19:00:00.000Z");
    expect(dayEndISO("2026-12-18")).toBe("2026-12-18T19:00:00.000Z");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(getBusinessCalendar().timeZone).toBe("Asia/Karachi");
  });
  it("needs no Node-only module, so the renderer can bundle it", () => {
    const src = readFileSync(join(here, "..", "..", "core", "src", "dates.ts"), "utf8");
    expect(src).not.toMatch(/^\s*import\s/m);
    expect(src).not.toMatch(/node:|require\(|process\./);
  });
});
