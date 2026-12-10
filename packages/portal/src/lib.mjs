// Pure helpers for the owner phone page. No DOM, no network: these run unchanged in the browser and in node --test.

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Money arrives in whole minor units (paisa, cents). Show two decimals with thousands separators. The currency label is the owner's own text. */
export function formatMinor(minor, label = "") {
  const n = Number.isFinite(minor) ? Math.round(minor) : 0;
  const sign = n < 0 ? "-" : "";
  const abs = Math.abs(n);
  const whole = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const text = `${whole}.${String(abs % 100).padStart(2, "0")}`;
  const tag = String(label).trim().slice(0, 6);
  return tag ? `${sign}${tag} ${text}` : `${sign}${text}`;
}

const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);

/** The calendar day before or after a YYYY-MM-DD date. Pure calendar arithmetic, so no time zone or daylight saving can shift it. */
export function addDays(date, n) {
  if (!isDate(date)) throw new Error("Not a date");
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** "Mon 7 Dec 2026". */
export function dayLabel(date) {
  if (!isDate(date)) return "";
  const d = new Date(`${date}T00:00:00Z`);
  return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** "14:05" from an ISO time, in the phone's own clock. Only used for "updated at"; business days always come from the shop. */
export function clockLabel(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** The nine digits of a pairing code typed as 123-456-789, 123 456 789 or 123456789. Null if it is not nine digits. */
export function cleanCode(text) {
  const digits = String(text ?? "").replace(/[\s-]/g, "");
  return /^\d{9}$/.test(digits) ? digits : null;
}

/** Show digits as the owner types, grouped in threes: 123-456-789. */
export function groupCode(text) {
  const d = String(text ?? "").replace(/\D/g, "").slice(0, 9);
  return [d.slice(0, 3), d.slice(3, 6), d.slice(6)].filter(Boolean).join("-");
}

export const methodLabels = { cash: "Cash", card: "Card", bank_transfer: "Bank transfer", other: "Other" };

/** Plain words for a failed answer. `reply` is the server's `{ ok:false, code, message, retryAfterSec? }`. */
export function problemText(reply) {
  switch (reply?.code) {
    case "DISABLED": return "The phone view is switched off in the shop's app. Ask the owner to switch it on.";
    case "RATE_LIMITED": return reply.retryAfterSec ? `Too many tries. Wait ${Math.ceil(reply.retryAfterSec)} seconds and try again.` : "Too many tries. Wait a little and try again.";
    case "PAIRING_INVALID": return "That code did not work. It may have expired or been used. Make a new code in the shop's app (Settings, Phone view).";
    case "UNAUTHORIZED": return "This phone is not connected any more. Connect it again with a new code.";
    case "BAD_REQUEST": return reply.message || "That request could not be understood.";
    default: return reply?.message || "Something went wrong. Try again.";
  }
}

export const unreachableText = "Cannot reach the shop computer. Check that you are on the shop's WiFi and that Tillbase is open there.";

/** Whether the day shown is the shop's today (so "next day" is not offered past it). */
export function canGoForward(date, today) {
  return isDate(date) && isDate(today) && date < today;
}
