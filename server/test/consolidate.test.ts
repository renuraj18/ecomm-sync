import { describe, expect, it } from "vitest";
import { consolidate, groupFacts, type FactRow } from "../src/market-facts.js";
import type { Firm } from "../src/config.js";

const TODAY = "2026-12-08";
const AT = "2026-12-08T04:00:00Z";
const firm = (name: string, o: Partial<Firm> = {}): Firm => ({
  name, sheetTab: name, storeId: "store", flipkartAccount: null, amazonAccount: null, active: true, ...o,
});
const day = (platform: FactRow["platform"], firmName: string, date: string, state: "paid" | "upcoming", net: number, at = AT): FactRow => ({
  firm: firmName, platform, kind: "pay-day", key: date, data: JSON.stringify({ state, net }), at,
});
const run = (rows: FactRow[], firms: Firm[], includePaused = false) => consolidate(groupFacts(rows), firms, TODAY, includePaused);

describe("Consolidated payments", () => {
  it("adds coming days from today on, and keeps deductions apart", () => {
    const c = run([
      day("meesho", "A", "2026-12-07", "upcoming", 999), // already passed: not coming
      day("meesho", "A", "2026-12-08", "upcoming", 1000),
      day("meesho", "A", "2026-12-09", "upcoming", -200),
    ], [firm("A")]);
    expect(c.coming).toBe(800);
    expect(c.takenFromYou).toBe(-200);
    expect(c.deductionDays).toBe(1);
    expect(c.comingDays).toBe(2);
  });

  it("counts received only for the last 30 days", () => {
    const c = run([
      day("flipkart", "A", "2026-11-08", "paid", 500), // 31 days back: outside the window
      day("flipkart", "A", "2026-11-09", "paid", 300), // 29 days back: inside
      day("flipkart", "A", "2026-12-08", "paid", 100),
    ], [firm("A", { flipkartAccount: "fk" })]);
    expect(c.from).toBe("2026-11-09");
    expect(c.received).toBe(400);
    expect(c.totals.flipkart.received).toBe(400);
  });

  it("takes Flipkart's outstanding total as coming, with the undated part apart", () => {
    const c = run([
      day("flipkart", "A", "2026-12-08", "upcoming", -312.53),
      day("flipkart", "A", "2026-12-10", "upcoming", 2049.82),
      { firm: "A", platform: "flipkart", kind: "pay-total", key: "outstanding", data: JSON.stringify({ net: 3211.42 }), at: AT },
    ], [firm("A", { storeId: null, flipkartAccount: "fk" })]);
    expect(c.coming).toBe(3211.42);
    expect(c.totals.flipkart.coming).toBe(3211.42);
    expect(c.undated).toBe(1474.13);
    expect(c.takenFromYou).toBe(-312.53);
  });

  it("counts a passed coming day as received until it is read as paid, unless a newer list dropped it", () => {
    const c = run([
      day("meesho", "A", "2026-12-05", "upcoming", -900, "2026-12-04T04:00:00Z"), // dropped from newer lists
      day("meesho", "A", "2026-12-07", "upcoming", 2000, "2026-12-07T04:00:00Z"), // paid yesterday, not re-read yet
      day("meesho", "A", "2026-12-08", "upcoming", 500, "2026-12-07T04:00:00Z"),
    ], [firm("A")]);
    expect(c.received).toBe(2000);
    expect(c.coming).toBe(500);
    expect(c.daily).toEqual([
      { date: "2026-12-07", platform: "meesho", state: "paid", net: 2000 },
      { date: "2026-12-08", platform: "meesho", state: "upcoming", net: 500 },
    ]);
  });

  it("marks a configured marketplace with no payments read as unread, and one never set up as none", () => {
    const c = run([day("meesho", "A", "2026-12-08", "upcoming", 100)], [
      firm("A", { storeId: "s", flipkartAccount: "fk", amazonAccount: null }),
    ]);
    expect(c.firms[0]!.cells.meesho).toMatchObject({ state: "read", coming: 100 });
    expect(c.firms[0]!.cells.flipkart).toEqual({ state: "unread" });
    expect(c.firms[0]!.cells.amazon).toEqual({ state: "none" });
    expect(c.notRead).toBe(1);
    // An unread figure adds nothing: it is not counted as zero, and not as the sum either.
    expect(c.totals.flipkart).toEqual({ coming: 0, received: 0 });
  });

  it("leaves paused firms out unless asked, and never lets their figures into the totals", () => {
    const rows = [day("meesho", "A", "2026-12-08", "upcoming", 100), day("meesho", "B", "2026-12-08", "upcoming", 50)];
    const firms = [firm("A"), firm("B", { active: false })];
    expect(run(rows, firms).coming).toBe(100);
    expect(run(rows, firms).firms.map((f) => f.firm)).toEqual(["A"]);
    const all = run(rows, firms, true);
    expect(all.coming).toBe(150);
    expect(all.firms.find((f) => f.firm === "B")!.paused).toBe(true);
  });

  it("ignores payment rows for firms that are no longer configured", () => {
    const c = run([day("meesho", "Gone", "2026-12-08", "upcoming", 100)], [firm("A")]);
    expect(c.coming).toBe(0);
    expect(c.firms.map((f) => f.firm)).toEqual(["A"]);
  });

  it("gives chart bars for the 7 days before today (paid) and the 7 from today (coming), by marketplace", () => {
    const c = run([
      day("meesho", "A", "2025-12-01", "paid", 10), // far back: not on the chart
      day("meesho", "A", "2026-12-07", "paid", 60),
      day("flipkart", "A", "2026-12-07", "paid", 40),
      day("meesho", "A", "2026-12-08", "upcoming", 30),
      day("meesho", "A", "2026-12-16", "upcoming", 99), // beyond 7 days: not on the chart
    ], [firm("A", { flipkartAccount: "fk" })]);
    expect(c.daily).toEqual([
      { date: "2026-12-07", platform: "meesho", state: "paid", net: 60 },
      { date: "2026-12-07", platform: "flipkart", state: "paid", net: 40 },
      { date: "2026-12-08", platform: "meesho", state: "upcoming", net: 30 },
    ]);
  });

  it("reports the oldest read so a stale total can be seen", () => {
    const c = run([
      day("meesho", "A", "2026-12-08", "upcoming", 1, "2026-12-08T04:00:00Z"),
      day("flipkart", "A", "2026-12-08", "upcoming", 1, "2026-12-07T10:00:00Z"),
    ], [firm("A", { flipkartAccount: "fk" })]);
    expect(c.oldestRead).toBe("2026-12-07T10:00:00Z");
    expect(c.firms[0]!.lastRead).toBe("2026-12-07T10:00:00Z");
  });
});
