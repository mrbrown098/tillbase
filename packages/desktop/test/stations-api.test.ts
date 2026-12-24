import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { StationService, openDatabase, type Db } from "@tillbase/core";
import { createHandlers } from "../electron/handlers";
import type { TillbaseApi } from "../shared/api";

let db: Db;
let api: TillbaseApi;
beforeEach(async () => {
  db = openDatabase(":memory:");
  api = createHandlers(db, "T1", () => Date.parse("2026-12-23T10:00:00Z"));
  await api.setupOwner("Boss", "1111");
});
afterEach(() => db.close());

async function asStaff(name: string, role: "manager" | "cashier") {
  const owner = (await api.loginUsers()).find((u) => u.role === "owner")!;
  await api.createStaff({ name, pin: "2222", role });
  await api.logout();
  await api.login((await api.loginUsers()).find((u) => u.name === name)!.id, "2222");
  return owner;
}

describe("stations API", () => {
  it("adds a station with a pairing code, lists it, and audits everything", async () => {
    const { station, code } = await api.addStation({ name: "Kitchen", kind: "kitchen" });
    expect(code).toMatch(/^\d{3}-\d{3}-\d{3}$/);
    expect((await api.listStations()).map((s) => [s.name, s.status])).toEqual([["Kitchen", "waiting"]]);
    // the code works through the same service the station gateway uses
    expect(new StationService(db, () => Date.parse("2026-12-23T10:00:00Z")).pair(code)?.station.id).toBe(station.id);
    expect((await api.listStations())[0]!.status).toBe("paired");
    const next = await api.newStationCode(station.id);
    expect(next.code).not.toBe(code);
    expect((await api.renameStation(station.id, "Hot kitchen")).name).toBe("Hot kitchen");
    expect(await api.removeStation(station.id)).toEqual([]);
    const actions = (await api.listAudit({})).map((e) => e.action);
    for (const a of ["station.add", "station.code", "station.rename", "station.remove"]) expect(actions).toContain(a);
    expect(JSON.stringify(await api.listAudit({}))).not.toContain(code.replace(/-/g, ""));
  });

  it("is owner only", async () => {
    const { station } = await api.addStation({ name: "Kitchen", kind: "kitchen" });
    for (const role of ["manager", "cashier"] as const) {
      await asStaff(`S-${role}`, role);
      await expect(api.listStations()).rejects.toThrow(/permission/);
      await expect(api.addStation({ name: "X", kind: "bar" })).rejects.toThrow(/permission/);
      await expect(api.newStationCode(station.id)).rejects.toThrow(/permission/);
      await expect(api.removeStation(station.id)).rejects.toThrow(/permission/);
      await api.logout();
      const owner = (await api.loginUsers()).find((u) => u.role === "owner")!;
      await api.login(owner.id, "1111");
    }
  });

  it("removes an owner phone from the same list", async () => {
    const owner = (await api.loginUsers()).find((u) => u.role === "owner")!;
    db.prepare("INSERT INTO owner_view_devices (id, name, secret_salt, secret_hash, created_by, created_at) VALUES ('d1', 'Owner phone', 's', 'h', ?, '2026-12-01T00:00:00.000Z')").run(owner.id);
    expect((await api.listStations()).map((s) => s.kind)).toEqual(["owner_phone"]);
    expect(await api.removeStation("d1")).toEqual([]);
    expect((await api.listAudit({})).some((e) => e.action === "ownerview.revoke")).toBe(true);
  });
});
