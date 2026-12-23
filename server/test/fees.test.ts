import { describe, expect, it } from "vitest";
import { DEFAULT_PROFIT_RATES, getProfitRates, saveProfitRates } from "../src/config.js";
import { orderFees } from "../src/fees.js";
import { dayNumber } from "../src/today.js";

const rates = { ...DEFAULT_PROFIT_RATES, meeshoFee: 11, meeshoLower: 2, amazonShipping: 0 };
const fee = (platform: string, value: number | null, title = "Kolam saree", qty = 1, date = "10-Dec-2026") =>
  Math.round(orderFees({ platform, value, title, qty, day: dayNumber(date)! }, rates).fees * 100) / 100;

describe("fees per order", () => {
  it("matches what Amazon took from settled orders", () => {
    expect(fee("Amazon", 850)).toBe(56.64);
    expect(fee("Amazon", 1000)).toBe(56.64);
    expect(fee("Amazon", 1250)).toBe(314.47);
    expect(fee("Amazon", 2499)).toBe(535.54);
    expect(fee("Amazon", 1100, "Vesti")).toBe(339.84);
    expect(fee("Amazon", 1999, "Kolam Saree, Matching Shirt & Vesti Combo")).toBe(588.57);
    expect(fee("Amazon", 2200, "Bridal Saree, Matching Shirt & Vesti Combo")).toBe(638.38);
  });

  it("goes by the price of one piece on Amazon", () => {
    expect(fee("Amazon", 1700, "Saree", 2)).toBe(113.28);
  });

  it("adds Amazon shipping once per order", () => {
    expect(orderFees({ platform: "Amazon", value: 850, title: "Saree", qty: 1, day: 0 }, { ...rates, amazonShipping: 100 }).fees).toBeCloseTo(156.64);
  });

  it("takes only a fixed fee on Flipkart, since December", () => {
    expect(fee("Flipkart", 722)).toBe(17.7);
    expect(fee("Flipkart", 1351)).toBe(17.7);
    expect(fee("Flipkart", 1718)).toBe(29.5);
    expect(fee("Flipkart", 854, "Saree", 1, "11-Nov-2026")).toBe(0);
  });

  it("keeps Meesho's charge apart from orders sold below the saved price", () => {
    expect(orderFees({ platform: "Meesho", value: 700, title: null, qty: 1, day: 0 }, rates)).toEqual({ fees: 25, lower: 14 });
  });

  it("stays a number for an order with no price", () => {
    expect(["Meesho", "Flipkart", "Amazon", "Other"].map((p) => fee(p, null))).toEqual([11, 17.7, 56.64, 0]);
  });
});

describe("saved rates", () => {
  const db = (saved: unknown) => {
    let value = JSON.stringify(saved);
    const statement = { bind: (...a: unknown[]) => { if (a.length > 1) value = String(a[1]); return statement; }, first: async () => ({ value }), run: async () => ({}) };
    return { prepare: () => statement } as unknown as D1Database;
  };

  it("drops the old flat % and keeps packing", async () => {
    expect(await getProfitRates(db({ packing: 25, Meesho: 0, Flipkart: 20, Amazon: 20 }))).toEqual({ ...DEFAULT_PROFIT_RATES, packing: 25 });
  });

  it("refuses a rate out of range", async () => {
    await expect(saveProfitRates(db({}), { meeshoLower: 101 })).rejects.toThrow("Meesho sold below the saved price must be a number from 0 to 100.");
    expect(await saveProfitRates(db({}), { amazonShipping: 120 })).toMatchObject({ amazonShipping: 120 });
  });
});
