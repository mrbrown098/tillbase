import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as core from "../src/index.js";

const script = resolve(fileURLToPath(import.meta.url), "..", "..", "..", "..", "scripts", "go-live-rehearsal.mjs");
const { rehearse } = (await import(/* @vite-ignore */ script)) as {
  rehearse: (c: unknown, o: { dir: string; sales?: number }) => Promise<{ checks: { name: string; ok: boolean; detail: string }[]; failed: number; figures: Record<string, number> }>;
};

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "tillbase-rehearsal-test-")); dirs.push(d); return d; };

describe("go-live rehearsal", { timeout: 60_000 }, () => {
  it("runs a whole fast-food day, backup and restore with every check passing", async () => {
    const r = await rehearse(core, { dir: tmp(), sales: 120 });
    expect(r.checks.filter((c) => !c.ok)).toEqual([]);
    expect(r.failed).toBe(0);
    expect(r.checks.length).toBeGreaterThanOrEqual(30);
    // The day has really happened: sales, a refund, a void, card and cash.
    expect(r.figures.salesTotal).toBeGreaterThan(100);
    expect(r.figures.refundedMinor).toBeGreaterThan(0);
    expect(r.figures.voidedMinor).toBeGreaterThan(0);
    expect((r.figures.receivedByMethod as unknown as Record<string, number>).card).toBeGreaterThan(0);
  });
  it("covers the things a go-live depends on", async () => {
    const r = await rehearse(core, { dir: tmp(), sales: 40 });
    const names = r.checks.map((c) => c.name).join("\n");
    for (const part of ["day close", "drawer", "stock", "deals", "refund", "void", "backup", "restore", "integrity", "money is whole minor units"]) expect(names).toContain(part);
  });
  it("is repeatable: the same day gives the same figures", async () => {
    const a = await rehearse(core, { dir: tmp(), sales: 60 });
    const b = await rehearse(core, { dir: tmp(), sales: 60 });
    expect(a.figures.billedMinor).toBe(b.figures.billedMinor);
    expect(a.figures.salesTotal).toBe(b.figures.salesTotal);
  });
  it("handles an empty extra day and a busy one", async () => {
    expect((await rehearse(core, { dir: tmp(), sales: 0 })).failed).toBe(0);
    expect((await rehearse(core, { dir: tmp(), sales: 400 })).failed).toBe(0);
  }, 60_000);
});
