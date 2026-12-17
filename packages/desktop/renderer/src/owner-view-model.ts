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
