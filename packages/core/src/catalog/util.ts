import type { VariantAxisValue } from "./types.js";

export const nowIso = (): string => new Date().toISOString();

export function cleanName(label: string, v: unknown, max = 80): string {
  const s = typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "";
  if (!s) throw new Error(`${label} is required`);
  if (s.length > max) throw new Error(`${label} must be at most ${max} characters`);
  return s;
}

export function wholeMoney(label: string, v: unknown, allowNegative = false): number {
  if (typeof v !== "number" || !Number.isInteger(v) || (!allowNegative && v < 0)) {
    throw new Error(`${label} must be a whole amount${allowNegative ? "" : " of 0 or more"}`);
  }
  return v;
}

export function wholeCount(label: string, v: unknown, min = 0): number {
  if (typeof v !== "number" || !Number.isInteger(v) || v < min) throw new Error(`${label} must be a whole number of ${min} or more`);
  return v;
}

export function blankToNull(v: string | null | undefined, max = 60): string | null {
  const s = (v ?? "").trim();
  if (!s) return null;
  if (s.length > max) throw new Error(`That code is too long (at most ${max} characters)`);
  return s;
}

/** Axes in a fixed form: trimmed, each axis named once, sorted by axis name. Throws a plain-English error. */
export function normaliseAxes(axes: VariantAxisValue[]): VariantAxisValue[] {
  if (!Array.isArray(axes) || axes.length === 0) throw new Error("Choose at least one thing that makes this variant different, such as a size");
  if (axes.length > 6) throw new Error("A variant can differ in at most 6 ways");
  const seen = new Set<string>();
  const out = axes.map((a) => ({ axis: cleanName("Axis name", a?.axis, 40), value: cleanName("Axis value", a?.value, 40) }));
  for (const a of out) {
    const k = a.axis.toLowerCase();
    if (seen.has(k)) throw new Error(`"${a.axis}" is used twice in one variant`);
    seen.add(k);
  }
  return out.sort((x, y) => x.axis.toLowerCase().localeCompare(y.axis.toLowerCase()));
}

/** The combination as one string, the same however it was typed (case and spacing do not matter). */
export function axisKey(axes: VariantAxisValue[]): string {
  return JSON.stringify(normaliseAxes(axes).map((a) => [a.axis.toLowerCase(), a.value.toLowerCase()]));
}

export function axisNames(axes: VariantAxisValue[]): string {
  return JSON.stringify(normaliseAxes(axes).map((a) => a.axis.toLowerCase()));
}

export function parseJson<T>(text: string | null | undefined, fallback: T): T {
  if (!text) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

export function uniqueMessage(e: unknown, what: string): Error {
  if (e instanceof Error && /UNIQUE constraint failed/.test(e.message)) return new Error(`${what} is already used`);
  return e instanceof Error ? e : new Error(String(e));
}

/** Round to the nearest multiple of `step` (half rounds up). `step` 1 changes nothing. */
export function roundToStep(value: number, step: number): number {
  if (step <= 1) return value;
  return Math.floor(value / step + 0.5) * step;
}
