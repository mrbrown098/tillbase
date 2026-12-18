import { toMinor } from "@tillbase/core/money";
import { addDays, dayEndISO, dayStartISO, getBusinessCalendar, localDate, startOfMonth, wallClock } from "./shop-clock";

/** Parse what a person typed ("12", "12.5", "1,200.00") into minor units, or null if invalid. */
export function parseMoney(text: string): number | null {
  const t = text.trim().replace(/,/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  return toMinor(Number(t));
}

/** Parse a positive or negative quantity such as "3" or "0.5". */
export function parseQty(text: string): number | null {
  const t = text.trim();
  if (!/^-?\d+(\.\d+)?$/.test(t)) return null;
  return Number(t);
}

/** Minor units to a plain editable decimal string, e.g. 1250 -> "12.50". */
export function minorToInput(minor: number): string {
  return (minor / 100).toFixed(2);
}

/** Tax rate basis points to percent text, e.g. 1800 -> "18". */
export function bpToPercent(bp: number): string {
  return String(bp / 100);
}

export function percentToBp(text: string): number | null {
  const t = text.trim();
  if (t === "") return 0;
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  return Math.round(Number(t) * 100);
}

/** The shop's time zone for `Intl` (undefined means this computer's own). */
function shopZone(): string | undefined {
  return getBusinessCalendar().timeZone || undefined;
}

/** A moment as the shop's clock shows it, e.g. "17 Dec 2026, 4:20 pm". */
export function formatDateTime(iso: string, locale?: string): string {
  return new Date(iso).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short", timeZone: shopZone() });
}

/** The time of day on the shop's clock, e.g. "4:20 pm". */
export function formatClock(iso: string, locale?: string): string {
  return new Date(iso).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", timeZone: shopZone() });
}

/** Good morning / afternoon / evening by the shop's wall clock (not the cut-off). */
export function greetingFor(when: Date = new Date()): string {
  const hour = wallClock(when).hour;
  return hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
}

/** A business day (YYYY-MM-DD) in words, e.g. "Thursday, 17 December". */
export function dayInWords(day: string, locale?: string): string {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString(locale, { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
}

/** A business day as "17 Dec". */
export function shortDayLabel(day: string, locale?: string): string {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString(locale, { day: "numeric", month: "short", timeZone: "UTC" });
}

/** Start of today's business day and start of the next one, as ISO strings (start inclusive, end exclusive). */
export function todayRange(now: Date = new Date()): { from: string; to: string } {
  const day = localDate(now);
  return { from: dayStartISO(day), to: dayEndISO(day) };
}

/** The shop's business day for a moment (today by default), as YYYY-MM-DD. */
export function isoDay(when: Date = new Date()): string {
  return localDate(when);
}

export function shiftDay(day: string, delta: number): string {
  return addDays(day, delta);
}

export const periods = {
  today: (now: Date = new Date()) => ({ from: isoDay(now), to: isoDay(now) }),
  yesterday: (now: Date = new Date()) => ({ from: shiftDay(isoDay(now), -1), to: shiftDay(isoDay(now), -1) }),
  week: (now: Date = new Date()) => ({ from: shiftDay(isoDay(now), -6), to: isoDay(now) }),
  month: (now: Date = new Date()) => ({ from: startOfMonth(isoDay(now)), to: isoDay(now) }),
  lastMonth: (now: Date = new Date()) => {
    const last = shiftDay(startOfMonth(isoDay(now)), -1);
    return { from: startOfMonth(last), to: last };
  },
} as const;

export const periodLabels: Record<keyof typeof periods, string> = {
  today: "Today",
  yesterday: "Yesterday",
  week: "Last 7 days",
  month: "This month",
  lastMonth: "Last month",
};
