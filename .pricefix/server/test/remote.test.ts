import { describe, expect, it } from "vitest";
import { DEFAULT_EXTENSION, validateExtensionSettings } from "../src/config.js";
import { COMMAND_TTL_MS, cleanReport, isOnline, pendingCommand } from "../src/remote.js";

const now = Date.parse("2026-11-30T10:00:00Z");
const ago = (ms: number) => new Date(now - ms).toISOString();

describe("remote control", () => {
  it("drops commands that waited too long", () => {
    const row = { command: "full", command_id: "a", command_at: ago(1000) };
    expect(pendingCommand(row, now)).toEqual({ id: "a", type: "full" });
    expect(pendingCommand({ ...row, command_at: ago(COMMAND_TTL_MS + 1) }, now)).toBeNull();
    expect(pendingCommand({ ...row, command: "delete" }, now)).toBeNull();
  });

  it("calls a browser online only after a recent check-in", () => {
    expect(isOnline(ago(30_000), now)).toBe(true);
    expect(isOnline(ago(120_000), now)).toBe(false);
    expect(isOnline(null, now)).toBe(false);
  });

  it("keeps only expected report fields", () => {
    const r = cleanReport({ running: false, progress: { step: 2 }, version: "x".repeat(99), extra: 1 });
    expect(r.progress).toBeNull();
    expect(r.version).toHaveLength(20);
    expect(r).not.toHaveProperty("extra");
    expect(cleanReport(null).lastSync).toBeNull();
  });

  it("validates the new timing settings", () => {
    expect(validateExtensionSettings({ ...DEFAULT_EXTENSION, priceLookupsPerSync: 0 }).priceLookupsPerSync).toBe(0);
    expect(() => validateExtensionSettings({ ...DEFAULT_EXTENSION, priceWaitSeconds: 1 })).toThrow(/Price search wait/);
  });
});
