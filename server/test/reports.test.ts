import { bestListings, titleWords } from "../src/reports.js";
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
    expect(r.cards[2]!.now).toMatchObject({ orders: 5, cancelled: 1, returned: 1, net: 4 });
    expect(r.cards[2]!.before.orders).toBe(2);
    expect(r.periods).toHaveLength(12);
    expect(r.periods.at(-2)).toMatchObject({ label: "Nov 2026", orders: 11, partial: true });
    expect(r.periods.at(-1)).toMatchObject({ orders: 5, partial: false, current: true });
    expect(r.masters).toMatchObject([{ name: "KOL", orders: 5 }]);
    expect(r.undated).toBe(3);
  });

  it("lists the SKUs under each master with price per piece, returns and what is left after them", () => {
    const sku = (s: string, extra: Partial<Group>) => group("06-Dec-2026", 0, { master: "KOL", sku: s, ...extra });
    const groups = [
      // 4 pieces at ₹100 sold, one order of 2 pieces returned with ₹30 of return charges.
      sku("RED", { orders: 3, qty: 4, value: 400, returnedValue: 200, charges: 30, returned: 1 }),
      sku("BLUE", { orders: 2, qty: 2, value: 200, cancelled: 1 }),
    ];
    const [m] = buildReport(groups, "month", n("06-Dec-2026"), null).masters;
    expect(m).toMatchObject({ name: "KOL", pieces: 6, perPiece: 100, returnedValue: 200, charges: 30, money: 370 });
    // Most money first: BLUE keeps ₹200; RED keeps ₹170 after its returns and charges.
    expect(m!.skus.map((s) => s.sku)).toEqual(["BLUE", "RED"]);
    expect(m!.skus[1]).toMatchObject({ sku: "RED", money: 170, perPiece: 100 });
  });
});

describe("best-selling listings", () => {
  const g = (product: string, sku: string, orders: number, cancelled = 0, returned = 0) => ({
    date: "01-Dec-2026", firm: "A", platform: "Meesho", master: null, product, sku, orders, cancelled, returned, qty: orders, value: 100 * orders, unpriced: 0,
  });

  it("ranks titles by net orders, with their SKUs and shared words", () => {
    const { listings, keywords } = bestListings([
      g("Silk Saree for Women", "R", 2), g("Silk Saree for Women", "B", 5, 1), g("Cotton Saree", "C", 3), g("Cancelled only", "X", 1, 1), g("Returned", "Y", 1, 0, 1),
    ]);
    expect(listings.map((l) => [l.title, l.net])).toEqual([["Silk Saree for Women", 6], ["Cotton Saree", 3], ["Returned", 1]]);
    expect(listings[0]!.skus).toEqual([{ sku: "B", net: 4 }, { sku: "R", net: 2 }]);
    expect(keywords[0]).toEqual({ word: "saree", listings: 2, orders: 9 });
  });

  it("leaves out filler words and numbers", () => {
    expect(titleWords("Men's Vesti & Shirt Combo for the 2026 Pongal, vesti")).toEqual(["men", "vesti", "shirt", "combo", "pongal"]);
  });
});
