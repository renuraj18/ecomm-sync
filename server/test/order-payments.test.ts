import { describe, expect, it } from "vitest";
import { DEFAULT_PROFIT_RATES } from "../src/config.js";
import { orderFees } from "../src/fees.js";
import { readOrderPayments } from "../src/order-payments.js";
import { buildProfit, type OrderRow } from "../src/profit.js";

const API = "https://supplier.meesho.com/api/payouts/payments/all-ui-data";
const page = (kind: number, day: string) => `https://supplier.meesho.com/panel/v3/new/payouts/abc/payments/payment-details/${kind}/${day}?page=1`;
const row = (id: string, liveOrderStatus: string, netAmount: number, more = {}) => ({ subOrderNum: id, liveOrderStatus, netAmount, claim: 0, compensation: 0, ...more });

describe("order payments", () => {
  it("reads a whole list, without returns and fees of other orders", () => {
    const orderPayments = [row("1_1", "Delivered", 640.72), row("2_1", "Return", -175), row("3_1", "RTO", 0), row("4_1", "", -4.18), row("5_1", "Delivered", 900, { claim: 200 })];
    expect(readOrderPayments(API, page(2, "2026-12-21"), { orderPayments, day: "2026-12-21", status: "paid" })).toEqual({
      state: "paid", day: "2026-12-21", whole: true, orders: [{ id: "1_1", amount: 640.72 }, { id: "5_1", amount: 700 }],
    });
  });

  it("reads one screen of a list somebody opened", () => {
    const body = { supplier_payout_response: { count: 40, payoutUIList: [row("1_1", "Shipped", 640.72)] } };
    expect(readOrderPayments(API, page(3, "unscheduled"), body)).toMatchObject({ state: "pending", day: null, whole: false, orders: [{ id: "1_1" }] });
    expect(readOrderPayments(API, page(2, "2026-12-21"), body)).toMatchObject({ state: "paid", day: "2026-12-21", whole: false });
    expect(readOrderPayments("https://supplier.meesho.com/api/other", page(3, "unscheduled"), body)).toBeNull();
  });
});

describe("Meesho fees from the payment", () => {
  const fee = (value: number | null, paid: number | null) => orderFees({ platform: "Meesho", day: 0, title: null, qty: 1, value, paid }, DEFAULT_PROFIT_RATES);

  it("is what is missing from the saved price, tax credits aside", () => {
    // Meesho's own breakdown: sold at 631, shipping 20.07 less 11.03, TCS 3.06, TDS 0.61, settled 618.29.
    expect(fee(631, 618.29).fees).toBeCloseTo(9.18, 1);
    expect(fee(631, 618.29).lower).toBe(0);
  });

  it("puts a larger gap down to a lower sale price", () => {
    const f = fee(700, 640);
    expect(f.fees).toBeCloseTo(56.34, 1);
    expect(f.fees - f.lower).toBeCloseTo(DEFAULT_PROFIT_RATES.meeshoFee);
    expect(fee(650, 688).lower).toBeLessThan(0);
  });

  it("goes by the typed rates until the payment is read", () => {
    expect(fee(1000, null)).toEqual({ fees: 33, lower: 22 });
  });
});

describe("profit with payments", () => {
  const day = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / 86_400_000;
  const order = (o: Partial<OrderRow>): OrderRow => ({
    date: "10-Dec-2026", firm: "One", platform: "Meesho", sku: "s", title: "Saree", master: null, status: "Shipped", qty: 1, value: 700, orders: 1, rto: 0, customer: 0, ...o,
  });

  it("counts read orders as exact and lists the SKUs sold for less", () => {
    const r = buildProfit({
      from: day("2026-12-01"), to: day("2026-12-31"), today: day("2026-12-31"), masters: new Map(), ads: new Map(), rates: DEFAULT_PROFIT_RATES,
      rows: [order({ paid: 640 }), order({ paid: 685 }), order({ sku: "t", paid: 685 }), order({ sku: "u" }), order({ status: "Returned", paid: 640 })],
    });
    expect(r.total).toMatchObject({ kept: 4, paidOrders: 3 });
    expect(r.soldLess).toEqual([{ firm: "One", sku: "s", read: 2, orders: 1, less: expect.closeTo(45.34, 1) }]);
    // Only the unread order's fee is still an estimate, besides the missing product costs.
    expect(r.estimates).toBeCloseTo(DEFAULT_PROFIT_RATES.meeshoFee + 700 * 0.022 + r.total.estimatedCost);
  });
});
