import { describe, expect, it } from "vitest";
import { inQuietHours, validateQuietHours } from "../src/config.js";

// 2026-12-08 at the given IST hour, as epoch milliseconds.
const ist = (hour: number) => Date.UTC(2026, 11, 8, hour - 6, 30);

describe("quiet hours", () => {
  it("covers a window that runs past midnight", () => {
    expect(inQuietHours(ist(22), 21, 9)).toBe(true);
    expect(inQuietHours(ist(3), 21, 9)).toBe(true);
    expect(inQuietHours(ist(12), 21, 9)).toBe(false);
    expect(inQuietHours(ist(9), 21, 9)).toBe(false);
  });

  it("covers a window inside one day", () => {
    expect(inQuietHours(ist(13), 12, 14)).toBe(true);
    expect(inQuietHours(ist(14), 12, 14)).toBe(false);
  });

  it("is off when not set", () => {
    expect(inQuietHours(ist(3), null, null)).toBe(false);
    expect(inQuietHours(ist(3), 5, 5)).toBe(false);
  });

  it("validates both hours or neither", () => {
    expect(validateQuietHours("", "")).toEqual({ quietFromHour: null, quietToHour: null });
    expect(validateQuietHours(21, 9)).toEqual({ quietFromHour: 21, quietToHour: 9 });
    expect(() => validateQuietHours(21, "")).toThrow();
    expect(() => validateQuietHours(24, 9)).toThrow();
    expect(() => validateQuietHours(9, 9)).toThrow();
  });
});
