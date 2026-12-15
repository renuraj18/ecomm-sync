import { describe, expect, it } from "vitest";
import { cancelledSince } from "../src/today.js";

describe("cancelledSince", () => {
  it("starts at midnight India time the day before", () => {
    // 2026-12-08 15:00 IST = 09:30 UTC
    const now = Date.parse("2026-12-08T09:30:00Z");
    expect(cancelledSince(now)).toBe("2026-12-06T18:30:00.000Z"); // 7 Dec 00:00 IST
  });
  it("is the same start all day", () => {
    const early = Date.parse("2026-12-08T00:10:00Z"); // 05:40 IST on 8 Dec
    expect(cancelledSince(early)).toBe("2026-12-06T18:30:00.000Z");
  });
});
