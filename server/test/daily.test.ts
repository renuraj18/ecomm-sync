import { describe, expect, it } from "vitest";
import { cameBackList, comingBackDays, dateKey, groupDaily, type DailyRow } from "../src/daily.js";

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

  it("gives each master SKU and seller SKU its price per piece, returned value, return charges and net money", () => {
    const rows = [
      row({ sub_order_id: "1", qty: 2, value: 1000 }),
      row({ sub_order_id: "2", value: 500, status: "Returned", return_date: "11-Dec-2026", is_return: 1, charges: 60 }),
      row({ sub_order_id: "3", value: 300, status: "Returned", return_date: "10-Dec-2026", is_return: 1, charges: 20 }),
    ];
    const { groups, totals } = groupDaily(rows, masters);
    // Same-day return: left out of value, but its charge is still a cost.
    expect(groups[0]).toMatchObject({ orders: 2, qty: 3, value: 1500, returnedValue: 500, charges: 80, money: 920, perPiece: 500 });
    expect(groups[0]!.skus[0]).toMatchObject({ sku: "KOL-WINE-M", value: 1500, returnedValue: 500, charges: 80, money: 920, perPiece: 500 });
    expect(totals).toMatchObject({ charges: 80, money: 920 });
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
    expect(groups[1]!.skus).toEqual([
      expect.objectContaining({ platform: "Meesho", firm: "Shanthi Boutique", sku: "NEW-SKU", orders: 2, cancelled: 0, returned: 0 }),
    ]);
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

  it("counts pieces that came back, also for a SKU with no orders that day", () => {
    const back = [{ platform: "Meesho", firm: "F", sku: "X-1", product: "Saree", size: null, qty: 1, master: null, return_type: "Courier return (RTO)", charge: 0 }];
    const r = groupDaily([], masters, back);
    expect(r.groups.map((g) => [g.name, g.orders, g.cameBack, g.skus[0]!.cameBack])).toEqual([["Saree", 0, 1, 1]]);
    expect(r.totals.cameBack).toBe(1);
  });

  it("takes cancelled and came back pieces off the net quantity, a same-day return only once", () => {
    const back = (sku: string, qty: number) => ({ platform: "Meesho", firm: "Shanthi Boutique", sku, product: null, size: null, qty, master: "KOL-WINE", return_type: null, charge: null });
    const rows = [
      row({ sub_order_id: "1", qty: 3 }),
      row({ sub_order_id: "2", status: "Cancelled" }),
      row({ sub_order_id: "3", status: "Returned", return_date: "10-Dec-2026" }),
    ];
    // One of the pieces back is the same-day return; the 5 of another SKU were ordered earlier.
    const { groups, totals } = groupDaily(rows, masters, [back("KOL-WINE-M", 1), back("KOL-WINE-S", 5)]);
    expect(groups[0]).toMatchObject({ qty: 3, cameBack: 6, netQty: -2 });
    expect(groups[0]!.skus.map((s) => [s.sku, s.netQty])).toEqual([["KOL-WINE-M", 3], ["KOL-WINE-S", -5]]);
    expect(totals.netQty).toBe(-2);
  });

  it("counts an exchange piece as sent out, but not as an order", () => {
    const x = { platform: "Meesho", firm: "Shanthi Boutique", sku: "KOL-WINE-M", product: null, qty: 1, master: "KOL-WINE" };
    const { groups } = groupDaily([row()], masters, [], [x]);
    expect(groups[0]).toMatchObject({ orders: 1, qty: 1, exchanged: 1, netQty: 2 });
  });

  it("gives an empty result for a day with no orders", () => {
    expect(groupDaily([], masters)).toEqual({
      groups: [],
      totals: { orders: 0, cancelled: 0, returned: 0, cameBack: 0, exchanged: 0, netQty: 0, qty: 0, value: 0, returnedValue: 0, charges: 0, money: 0, unpriced: 0, unmapped: 0 },
    });
  });

  it("turns sheet dates into sortable keys", () => {
    expect(dateKey("30-Nov-2026")).toBe("20261130");
    expect(dateKey("01-jan-2027")).toBe("20270101");
    expect(dateKey("09-Dec-2026") < dateKey("10-Dec-2026")).toBe(true);
    expect(() => dateKey("2026-12-10")).toThrow();
  });
});

describe("returns coming back", () => {
  it("lists every day of the period, zero where nothing is due, split by who sent the return", () => {
    const days = comingBackDays(
      [
        { date: "10-Dec-2026", return_type: "Customer return" },
        { date: "10-Dec-2026", return_type: "Courier return (RTO)" },
        { date: "10-Dec-2026", return_type: null },
        { date: "12-Dec-2026", return_type: "Customer return" },
      ],
      "09-Dec-2026",
      "12-Dec-2026",
    );
    expect(days).toEqual([
      { date: "09-Dec-2026", short: "09 Dec", customer: 0, rto: 0, other: 0, total: 0 },
      { date: "10-Dec-2026", short: "10 Dec", customer: 1, rto: 1, other: 1, total: 3 },
      { date: "11-Dec-2026", short: "11 Dec", customer: 0, rto: 0, other: 0, total: 0 },
      { date: "12-Dec-2026", short: "12 Dec", customer: 1, rto: 0, other: 0, total: 1 },
    ]);
  });

  it("walks across a month end", () => {
    const days = comingBackDays([], "30-Nov-2026", "02-Dec-2026");
    expect(days.map((d) => d.date)).toEqual(["30-Nov-2026", "01-Dec-2026", "02-Dec-2026"]);
  });
});

describe("returns that came back", () => {
  it("lists customer returns first, with reasons and charges", () => {
    const r = cameBackList([
      { platform: "Meesho", firm: "F", sku: "B", product: null, size: "M", return_type: "Courier return (RTO)", charge: 0 },
      { platform: "Meesho", firm: "F", sku: "A", product: null, size: "L", return_type: "Customer return (Have size / fit related issues)", charge: 157 },
      { platform: "Amazon", firm: "F", sku: "C", product: null, size: null, return_type: "Customer return (CR-UNWANTED_ITEM)", charge: null },
    ]);
    expect(r.items.map((i) => [i.sku, i.kind, i.reason, i.charge])).toEqual([
      ["A", "customer", "Have size / fit related issues", 157], ["C", "customer", "CR-UNWANTED_ITEM", null], ["B", "rto", null, 0],
    ]);
    expect([r.customer, r.rto, r.charges]).toEqual([2, 1, 157]);
  });
});
