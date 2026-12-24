import type { DayCloseReport } from "../../shared/api";
import { addDays } from "./shop-clock";

type Money = (minor: number) => string;
type Methods = DayCloseReport["receivedByMethod"];

const methodNames: [keyof Methods, string][] = [
  ["cash", "Cash"],
  ["card", "Card"],
  ["bank_transfer", "Bank transfer"],
  ["other", "Other"],
];

/** The four payment ways as rows, always in the same order so two days can be compared by eye. */
export function methodRows(m: Methods): { key: keyof Methods; label: string; minor: number }[] {
  return methodNames.map(([key, label]) => ({ key, label, minor: m[key] }));
}

/** What the drawer count says, in plain words. `null` means nobody counted yet. */
export function varianceWords(variance: number | null, money: Money): { text: string; tone: "good" | "bad" | "none" } {
  if (variance === null) return { text: "Not counted yet", tone: "none" };
  if (variance === 0) return { text: "Exact", tone: "good" };
  return variance < 0 ? { text: `Short by ${money(-variance)}`, tone: "bad" } : { text: `Over by ${money(variance)}`, tone: "bad" };
}

/** A date typed or picked, or null when it is not a real calendar day. */
export function validDay(text: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const [y, m, d] = text.split("-").map(Number) as [number, number, number];
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? text : null;
}

/** The day before or after, never past `today` (a day that has not happened has no report). */
export function stepDay(day: string, delta: 1 | -1, today: string): string {
  const next = addDays(day, delta);
  return next > today ? today : next;
}
