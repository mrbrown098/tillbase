import { describe, expect, it } from "vitest";
import { countdown, parsePort, phoneAddress, splitDevices } from "../renderer/src/owner-view-model";

describe("phone view settings model", () => {
  it("counts down whole seconds and ends at zero", () => {
    const end = 1_000_000;
    expect(countdown(end, end - 300_000)).toBe("5:00");
    expect(countdown(end, end - 299_001)).toBe("5:00");
    expect(countdown(end, end - 61_000)).toBe("1:01");
    expect(countdown(end, end - 9_500)).toBe("0:10");
    expect(countdown(end, end - 1)).toBe("0:01");
    expect(countdown(end, end)).toBeNull();
    expect(countdown(end, end + 5000)).toBeNull();
  });

  it("accepts a port from 1024 to 65535 and explains the rest", () => {
    expect(parsePort(" 8787 ")).toEqual({ port: 8787 });
    expect(parsePort("1024")).toEqual({ port: 1024 });
    expect(parsePort("65535")).toEqual({ port: 65535 });
    for (const bad of ["", "abc", "80", "1023", "65536", "99999", "87.5", "-1", "123456"]) expect(parsePort(bad)).toHaveProperty("error");
  });

  it("separates phones that work from removed ones", () => {
    const d = (id: string, revokedAt: string | null) => ({ id, name: id, createdAt: "2026-01-01T00:00:00Z", lastUsedAt: null, revokedAt });
    const { active, removed } = splitDevices([d("a", null), d("b", "2026-02-01T00:00:00Z"), d("c", null)]);
    expect(active.map((x) => x.id)).toEqual(["a", "c"]);
    expect(removed.map((x) => x.id)).toEqual(["b"]);
  });

  it("builds the address a phone types, with an example until the owner fills it in", () => {
    expect(phoneAddress("192.168.1.7", 8787)).toBe("http://192.168.1.7:8787");
    expect(phoneAddress("  ", 9000)).toBe("http://192.168.1.20:9000");
  });
});
