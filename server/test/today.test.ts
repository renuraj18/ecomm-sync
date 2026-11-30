import { describe, expect, it } from "vitest";
import { openOrders, urgencyOf } from "../src/today.js";

const TODAY = "30-Nov-2026";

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
