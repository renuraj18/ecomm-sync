import { describe, expect, it } from "vitest";
import { dateKey, groupDaily, type DailyRow } from "../src/daily.js";

const row = (extra: Partial<DailyRow> = {}): DailyRow => ({
  platform: "Meesho", firm: "Shanthi Boutique", sub_order_id: "1", sku: "KOL-WINE-M", product: "Kolam saree",
  qty: 1, status: "Pending", order_date: "10-Dec-2026", return_date: null, value: 500, master: "KOL-WINE", ...extra,
});
const masters = [{ code: "KOL-WINE", colour: "Wine", name: "Kolam saree", variety: "Cotton" }];

describe("daily orders", () => {
  it("counts orders and totals per master SKU, leaving out cancelled ones from orders, qty and value", () => {
    const rows = [
      row({ sub_order_id: "1", qty: 2, value: 1000 }),
      row({ sub_order_id: "2", value: 500 }),
      row({ sub_order_id: "3", status: "Cancelled", value: 500 }),
    ];
    const { groups, totals } = groupDaily(rows, masters);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ master: "KOL-WINE", name: "Kolam saree", variety: "Cotton", colour: "Wine", orders: 2, cancelled: 1, qty: 3, value: 1500 });
    expect(totals).toMatchObject({ orders: 2, cancelled: 1, qty: 3, value: 1500, unmapped: 0 });
  });

  it("lists orders returned on the day they were placed and subtracts them", () => {
    const rows = [
      row({ sub_order_id: "1", qty: 2, value: 1000 }),
      row({ sub_order_id: "2", value: 500, status: "Returned", return_date: "10-Dec-2026" }),
      row({ sub_order_id: "3", value: 500, status: "Returned", return_date: "11-Dec-2026" }),
    ];
    const { groups, totals } = groupDaily(rows, masters);
    expect(groups[0]).toMatchObject({ orders: 2, returned: 1, qty: 3, value: 1500 });
    expect(groups[0]!.skus[0]).toMatchObject({ orders: 2, returned: 1 });
    expect(totals).toMatchObject({ orders: 2, returned: 1 });
  });

  it("keeps unmapped seller SKUs in their own groups and counts them in the total", () => {
    const rows = [
      row({ sub_order_id: "1" }),
      row({ sub_order_id: "2", sku: "NEW-SKU", master: null, product: "New listing", value: null }),
      row({ sub_order_id: "3", sku: "new-sku", master: null, product: "New listing", value: 200 }),
    ];
    const { groups, totals } = groupDaily(rows, masters);
    expect(groups.map((g) => g.master)).toEqual(["KOL-WINE", null]);
    expect(groups[1]).toMatchObject({ name: "New listing", orders: 2, unpriced: 1, value: 200 });
    expect(groups[1]!.skus).toEqual([{ platform: "Meesho", firm: "Shanthi Boutique", sku: "NEW-SKU", orders: 2, cancelled: 0, returned: 0 }]);
    expect(totals).toMatchObject({ orders: 3, unmapped: 2, unpriced: 1, value: 700 });
  });

  it("lists the seller SKUs of a master SKU, largest first", () => {
    const rows = [
      row({ sub_order_id: "1", sku: "KOL-WINE-S" }),
      row({ sub_order_id: "2", sku: "KOL-WINE-M" }),
      row({ sub_order_id: "3", sku: "KOL-WINE-M" }),
      row({ sub_order_id: "4", sku: "KOL-WINE-M", firm: "Key2Global", platform: "Flipkart" }),
    ];
    const [g] = groupDaily(rows, masters).groups;
    expect(g!.skus.map((s) => `${s.sku}:${s.orders}`)).toEqual(["KOL-WINE-M:2", "KOL-WINE-M:1", "KOL-WINE-S:1"]);
    expect(g!.skus[1]!.firm).toBe("Key2Global");
  });

  it("puts mapped groups first, then by orders", () => {
    const rows = [
      row({ sub_order_id: "1", sku: "X", master: null, product: "Unmapped big" }),
      row({ sub_order_id: "2", sku: "X", master: null, product: "Unmapped big" }),
      row({ sub_order_id: "3", sku: "X", master: null, product: "Unmapped big" }),
      row({ sub_order_id: "4" }),
    ];
    const { groups } = groupDaily(rows, masters);
    expect(groups.map((g) => g.master)).toEqual(["KOL-WINE", null]);
  });

  it("gives an empty result for a day with no orders", () => {
    expect(groupDaily([], masters)).toEqual({
      groups: [],
      totals: { orders: 0, cancelled: 0, returned: 0, qty: 0, value: 0, unpriced: 0, unmapped: 0 },
    });
  });

  it("turns sheet dates into sortable keys", () => {
    expect(dateKey("30-Nov-2026")).toBe("20261130");
    expect(dateKey("01-jan-2027")).toBe("20270101");
    expect(dateKey("09-Dec-2026") < dateKey("10-Dec-2026")).toBe(true);
    expect(() => dateKey("2026-12-10")).toThrow();
  });
});
