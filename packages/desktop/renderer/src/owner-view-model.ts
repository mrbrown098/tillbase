import type { OwnerViewDevice } from "../../shared/api";

/** "4:59" for the time left on a pairing code, or null once it has run out. Whole seconds, rounded up so it never shows 0:00 while still valid. */
export function countdown(expiresAtMs: number, nowMs: number): string | null {
  const left = Math.ceil((expiresAtMs - nowMs) / 1000);
  if (left <= 0) return null;
  return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
}

/** The port as typed, or a plain reason it cannot be used. The backend checks again. */
export function parsePort(text: string): { port: number } | { error: string } {
  const t = text.trim();
  if (!/^\d{1,5}$/.test(t)) return { error: "Type the port as a whole number, for example 8787." };
  const port = Number(t);
  if (port < 1024 || port > 65535) return { error: "The port must be a number from 1024 to 65535." };
  return { port };
}

/** The phones that still work, newest first, and the ones that were removed. */
export function splitDevices(devices: readonly OwnerViewDevice[]): { active: OwnerViewDevice[]; removed: OwnerViewDevice[] } {
  return { active: devices.filter((d) => !d.revokedAt), removed: devices.filter((d) => d.revokedAt) };
}

/** The address a phone types, given the computer's address on the WiFi (which only the person can look up). */
export function phoneAddress(host: string, port: number): string {
  return `http://${host.trim() || "192.168.1.20"}:${port}`;
}

/** The tunnel form as typed, or a plain reason it cannot be saved. An empty host means tunnel mode is off. The backend cleans the host and checks again. */
export function parseTunnel(
  hostText: string,
  hoursText: string,
  idleText: string,
): { host: string | null; sessionHours: number; idleMinutes: number } | { error: string } {
  const hours = hoursText.trim();
  if (!/^\d{1,3}$/.test(hours) || Number(hours) < 1 || Number(hours) > 72) return { error: "Stay signed in for a whole number of hours from 1 to 72." };
  const idle = idleText.trim();
  if (!/^\d{1,4}$/.test(idle) || (Number(idle) !== 0 && (Number(idle) < 5 || Number(idle) > 1440))) {
    return { error: "Sign out an unused phone after 0 (never) or 5 to 1440 minutes." };
  }
  const host = hostText.trim();
  return { host: host === "" ? null : host, sessionHours: Number(hours), idleMinutes: Number(idle) };
}

/** What the status says, in plain words, with whether it is good news. */
export function statusLine(s: { enabled: boolean; listening?: boolean; problem?: string | null }): { text: string; tone: "off" | "good" | "bad" } {
  if (!s.enabled) return { text: "Off. Nothing is listening.", tone: "off" };
  if (s.listening) return { text: "On and ready for phones.", tone: "good" };
  return { text: s.problem ? `On, but it could not start: ${s.problem}` : "On, but it is not listening yet.", tone: "bad" };
}
