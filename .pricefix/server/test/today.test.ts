import { describe, expect, it } from "vitest";
import { openOrders, returnWeeks, upcomingReturns, urgencyOf } from "../src/today.js";

const TODAY = "30-Nov-2026";

describe("return charts", () => {
  it("counts returns by the week they were raised, with their charges", () => {
    const row = (date: string, return_type: string, charge: number | null = null) => ({ date, return_type, charge });
    const weeks = returnWeeks([
      row("30-Nov-2026", "Customer return (size)", 157), row("24-Nov-2026", "Customer return", 175),
      row("23-Nov-2026", "Courier return (RTO)"), row("02-Nov-2026", "Courier return (RTO)"),
    ], "30-Nov-2026");
    expect(weeks.map((w) => [w.from, w.customer, w.rto])).toEqual([
      ["03-Nov-2026", 0, 0], ["10-Nov-2026", 0, 0], ["17-Nov-2026", 0, 1], ["24-Nov-2026", 2, 0],
    ]);
    expect(weeks[3]).toMatchObject({ to: "30-Nov-2026", charged: 2, chargeTotal: 332 });
  });
});

describe("upcoming returns", () => {
  it("puts parcels into late, the next 7 days and later", () => {
    const row = (date: string, return_type: string | null = null) => ({ date, return_type });
    const bars = upcomingReturns(
      [row("29-Nov-2026"), row("30-Nov-2026", "Customer return"), row("06-Dec-2026", "Courier return (RTO)"), row("07-Dec-2026")],
      "30-Nov-2026",
    );
    // Late, today and the 6 days after, then 8 weekly bars, then later.
    expect(bars).toHaveLength(17);
    expect(bars.map((b) => b.customer + b.rto + b.other)).toEqual([1, 1, 0, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(bars[1]).toMatchObject({ label: "30-Nov-2026", short: "Today", customer: 1 });
    expect(bars[7]).toMatchObject({ label: "06-Dec-2026", rto: 1 });
    expect(bars[8]).toMatchObject({ short: "07 Dec", label: "07-Dec-2026 to 13-Dec-2026" });
  });

  it("keeps returns more than a month out in the 8 weekly bars", () => {
    const row = (date: string) => ({ date, return_type: "Customer return" });
    const bars = upcomingReturns([row("20-Jan-2027"), row("15-Mar-2027")], "30-Nov-2026");
    expect(bars[14]).toMatchObject({ short: "18 Jan", customer: 1 }); // 20 Jan is in the week starting 18 Jan
    expect(bars[16]).toMatchObject({ short: "Later", customer: 1 }); // 15 Mar is past the 8 weeks
  });
});

describe("overview urgency", () => {
  it("ranks by dispatch date, then Meesho's flag", () => {
    expect(urgencyOf("29-Nov-2026", false, TODAY)).toBe("overdue");
    expect(urgencyOf("30-Nov-2026", false, TODAY)).toBe("today");
    expect(urgencyOf("01-Dec-2026", true, TODAY)).toBe("soon");
    expect(urgencyOf("01-Dec-2026", false, TODAY)).toBe("ontime");
    expect(urgencyOf(null, true, TODAY)).toBe("soon");
  });

  it("sorts by calendar date, not by text, with undated orders last", () => {
    const row = (sub_order_id: string, dispatch_date: string | null) => ({
      firm: "A", platform: "Meesho", sub_order_id, sku: null, product: null, size: null, qty: 1, status: "Pending", dispatch_date, breaching: 0,
    });
    const out = openOrders([row("none", null), row("dec", "01-Dec-2026"), row("nov", "30-Nov-2026")], TODAY);
    expect(out.map((o) => o.sub_order_id)).toEqual(["nov", "dec", "none"]);
  });
});

describe("orders Flipkart no longer lists", () => {
  it("asks to check them instead of calling them overdue", () => {
    const row = { firm: "A", platform: "Flipkart", sub_order_id: "OD1", sku: null, product: null, size: null, qty: 1, status: "Ready to Ship", dispatch_date: "29-Nov-2026", breaching: 0 };
    expect(openOrders([{ ...row, unlisted: 1 }], TODAY)[0]!.urgency).toBe("check");
    expect(openOrders([{ ...row, unlisted: 0 }], TODAY)[0]!.urgency).toBe("overdue");
  });
});
