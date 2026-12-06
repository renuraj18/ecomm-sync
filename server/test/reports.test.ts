import { describe, expect, it } from "vitest";
import { buildReport, periodStart, type Group } from "../src/reports.js";
import { dayNumber } from "../src/today.js";

const n = (date: string) => dayNumber(date)!;
const group = (date: string | null, orders: number, extra: Partial<Group> = {}): Group => ({
  date, firm: "A", platform: "Meesho", master: null, orders, cancelled: 0, returned: 0, qty: orders, value: orders * 100, unpriced: 0, ...extra,
});

describe("order reports", () => {
  it("starts weeks on Monday and months on the 1st", () => {
    expect(periodStart(n("06-Dec-2026"), "week")).toBe(n("30-Nov-2026")); // a Sunday
    expect(periodStart(n("30-Nov-2026"), "week")).toBe(n("30-Nov-2026"));
    expect(periodStart(n("06-Dec-2026"), "month", 1)).toBe(n("01-Nov-2026"));
    expect(periodStart(n("06-Jan-2027"), "month", 1)).toBe(n("01-Dec-2026"));
  });

  it("compares with the same days of the period before, and counts cancelled and returned apart", () => {
    const groups = [group("06-Dec-2026", 5, { cancelled: 1, returned: 1, master: "KOL" }), group("06-Nov-2026", 2), group("07-Nov-2026", 9), group(null, 3)];
    const r = buildReport(groups, "month", n("06-Dec-2026"), n("15-Nov-2026"));
    expect(r.cards[2]!.now).toMatchObject({ orders: 5, net: 3 });
    expect(r.cards[2]!.before.orders).toBe(2);
    expect(r.periods).toHaveLength(12);
    expect(r.periods.at(-2)).toMatchObject({ label: "Nov 2026", orders: 11, partial: true });
    expect(r.periods.at(-1)).toMatchObject({ orders: 5, partial: false, current: true });
    expect(r.masters).toMatchObject([{ name: "KOL", orders: 5 }]);
    expect(r.undated).toBe(3);
  });
});
