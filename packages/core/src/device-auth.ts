import { scryptSync, timingSafeEqual } from "node:crypto";

// Shared by the owner phone view and by stations: the same slow hash for codes and device secrets, and the same lock-out counter.

/** A slow, salted hash (scrypt) for the pairing code and the device secret, so a copy of the database cannot be used to guess them. */
export const slow = (value: string, salt: string): string => scryptSync(value, salt, 32).toString("hex");
export const same = (a: string, b: string): boolean => {
  const x = Buffer.from(a, "hex"), y = Buffer.from(b, "hex");
  return x.length === y.length && timingSafeEqual(x, y);
};
export const DUMMY_SALT = "0".repeat(32);

/** Counts failures in a window and locks for a while once there are too many. */
export class FailureLimiter {
  private readonly m = new Map<string, { fails: number; since: number; lockedUntil: number }>();
  constructor(private readonly now: () => number, private readonly max: number, private readonly windowMs: number, private readonly lockMs: number) {}
  /** Seconds to wait, or 0 when allowed. */
  wait(key: string): number {
    const e = this.m.get(key);
    return e ? Math.max(0, Math.ceil((e.lockedUntil - this.now()) / 1000)) : 0;
  }
  fail(key: string): void {
    const t = this.now();
    let e = this.m.get(key);
    if (!e || t - e.since > this.windowMs) e = { fails: 0, since: t, lockedUntil: 0 };
    e.fails++;
    if (e.fails >= this.max) { e.lockedUntil = t + this.lockMs; e.fails = 0; e.since = t; }
    this.m.set(key, e);
    if (this.m.size > 5_000) for (const [k, v] of this.m) if (v.lockedUntil < t && t - v.since > this.windowMs) this.m.delete(k);
  }
  ok(key: string): void { this.m.delete(key); }
}
