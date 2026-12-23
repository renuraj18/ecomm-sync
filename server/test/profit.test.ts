import { describe, expect, it } from "vitest";
import { DEFAULT_PROFIT_RATES } from "../src/config.js";
import { readFacts } from "../src/market-facts.js";
import { amazonAds, buildProfit, claimPayment, flipkartCharges, meeshoAds, settledFrom, type ByDay, type ClaimRow, type OrderRow } from "../src/profit.js";

/** 4% of Meesho sales, so the sums stay easy to follow. */
const RATES = { ...DEFAULT_PROFIT_RATES, meeshoFee: 0, meeshoLower: 4 };
const day = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / 86_400_000;
const byDate = (m: ByDay) => Object.fromEntries([...m].map(([d, n]) => [new Date(d * 86_400_000).toISOString().slice(0, 10), Math.round(n * 100) / 100]));
const total = (m: ByDay) => Math.round([...m.values()].reduce((a, n) => a + n, 0) * 100) / 100;

const masters = new Map([
  ["A", { name: "SAREE", combo: false, cost: 200 }],
  ["B", { name: "SHIRT", combo: false, cost: null }],
]);
const order = (o: Partial<OrderRow>): OrderRow => ({
  date: "10-Dec-2026", firm: "One", platform: "Meesho", sku: "s", title: "Saree", master: "A", status: "Shipped", qty: 1, value: 500, orders: 1, rto: 0, customer: 0, ...o,
});
const run = (rows: OrderRow[], o: Partial<Parameters<typeof buildProfit>[0]> = {}) =>
  buildProfit({ from: day("2026-12-01"), to: day("2026-12-31"), today: day("2026-12-31"), rows, masters, ads: new Map(), rates: RATES, ...o });

describe("profit", () => {
  it("counts sales and cost of kept orders only, and packing on every order", () => {
    const r = run([
      order({ orders: 2 }), order({ status: "Cancelled" }), order({ status: "Ready to Ship" }), order({ status: null }),
      order({ status: "Return delivered", customer: 160 }), order({ status: "Claim raised" }),
    ]);
    expect(r.total).toMatchObject({ orders: 7, cancelled: 1, waiting: 2, kept: 2, returned: 2, sales: 1000, savedCost: 400, fees: 40, customer: 160, packing: 140, profit: 260 });
  });

  it("includes return charges of orders that ended up cancelled", () => {
    expect(run([order({ status: "Cancelled", customer: 157 })]).total.profit).toBe(-177);
  });

  it("counts returns with no charge read, on Flipkart and Amazon", () => {
    const back = (o: Partial<OrderRow>) => order({ status: "Returned", uncharged: 1, ...o });
    expect(run([back({ platform: "Amazon" }), back({ platform: "Flipkart", uncharged: 0, customer: 150 }), back({}), order({ platform: "Amazon", uncharged: 1 })]).total)
      .toMatchObject({ returned: 3, uncharged: 1, customer: 150 });
  });

  it("multiplies cost by quantity and flags a price below it", () => {
    const { total: t } = run([order({ qty: 3, value: 500 })]);
    expect(t).toMatchObject({ savedCost: 600, badPrice: 1 });
  });

  it("estimates a missing cost from the firm's average", () => {
    const { total: t } = run([order({}), order({ master: "B", value: 1000 }), order({ master: null, value: 250 })]);
    expect(t).toMatchObject({ savedCost: 200, estimatedCost: 500, noCost: 2 });
  });

  it("counts only the chosen dates, and shares ads over shipped orders", () => {
    const ads = new Map([["One\nMeesho", new Map([[day("2026-12-10"), 90], [day("2026-11-30"), 500]])]]);
    const r = run([order({ orders: 2 }), order({ status: "Returned", master: "B" }), order({ date: "30-Nov-2026" })], { ads });
    expect(r.total).toMatchObject({ orders: 3, ads: 90 });
    expect(r.skus.map((s) => [s.code, s.ads])).toEqual([["A", 60], ["B", 30]]);
    expect(r.bars).toHaveLength(31);
    expect(r.bars[9]).toMatchObject({ date: "2026-12-10", orders: 3, ads: 90 });
    expect(r.skus.reduce((n, s) => n + s.profit, 0)).toBeCloseTo(r.total.profit);
  });

  it("takes off the returns new orders will still have", () => {
    const old = [order({ date: "10-Dec-2026", orders: 15 }), order({ date: "10-Dec-2026", status: "Returned", orders: 5, customer: 500 })];
    const r = run([...old, order({ date: "28-Dec-2026", orders: 20 })]);
    // A quarter of 20 more come back; each loses 500 - 200 - 20 and costs a 100 return charge.
    expect(r.later).toMatchObject({ rate: 25, profit: r.total.profit - 5 * 380 });
    expect(run(old).later).toBeNull();
  });

  it("lists sets linked to a single product", () => {
    const title = "Saree with shirt and vesti";
    expect(run([order({ title, sku: "x" }), order({ title, sku: "y", status: "Returned" })]).combos).toMatchObject([{ sku: "x", master: "A" }]);
    const vs = new Map([["K-VS-COMBO", { name: "K", combo: false, cost: 900 }]]);
    expect(run([order({ title, master: "K-VS-COMBO" })], { masters: vs }).combos).toEqual([]);
  });
});

describe("claims", () => {
  const paid = "Your claim payment of Rs 1,021.53 for this order was done on 5 Dec 2026 with a transaction id: X1";
  const claim = (c: Partial<ClaimRow>): ClaimRow =>
    ({ firm: "One", platform: "Meesho", master: "A", order: "Claim approved", status: "Rejected", raised: "03-Dec-2026", reply: null, qty: 1, value: 500, ...c });

  it("reads the amount and day from Meesho's reply", () => {
    expect(claimPayment(paid)).toEqual({ amount: 1021.53, day: day("2026-12-05") });
    expect(claimPayment("We regret to inform you that your claim was rejected.")).toBeNull();
    expect(claimPayment(null)).toBeNull();
  });

  it("adds what was paid, takes off lost goods, and leaves open claims out of the profit", () => {
    const r = run([], { claims: [claim({ status: "Approved", reply: paid }), claim({}), claim({ status: "Open" })] });
    expect(r.total).toMatchObject({ claimsApproved: 1, claimsRejected: 1, claimsOpen: 1, claimPaid: 1021.53, claimLost: 400, claimOpenCost: 200, profit: 621.53 });
    expect(r.bars[4]).toMatchObject({ claimPaid: 1021.53 });
    expect(r.bars[2]).toMatchObject({ claimLost: 200 });
    expect(r.skus).toMatchObject([{ code: "A", profit: 621.53 }]);
  });

  it("counts only claims of the chosen dates, and never the goods of a kept order twice", () => {
    expect(run([], { claims: [claim({ raised: "30-Nov-2026" }), claim({ raised: null })] }).total.claimsRejected).toBe(0);
    expect(run([], { claims: [claim({ order: "Shipped" })] }).total.claimLost).toBe(0);
  });
});

describe("ads by day", () => {
  it("dates Meesho ads two days before the payout, and counts a negative payout's ads once", () => {
    const { byDay, readTo } = meeshoAds([
      { date: "2026-12-07", state: "paid", net: 10, ads: 100 },
      { date: "2026-12-08", state: "upcoming", net: -50, ads: 60 },
      { date: "2026-12-10", state: "paid", net: 5, ads: 200 },
      { date: "2026-12-11", state: "paid", net: 5, ads: 0 },
      { date: "2026-12-14", state: "upcoming", net: 5, ads: 0 },
    ]);
    expect(byDate(byDay)).toEqual({ "2026-12-05": 100, "2026-12-06": 60, "2026-12-07": 70, "2026-12-08": 70 });
    expect(readTo).toBe(day("2026-12-09"));
  });

  it("adds only new Flipkart charges once a payout has gone", () => {
    const ads = flipkartCharges([
      { day: day("2026-12-20"), total: 300, due: { "2026-12-21": 200, "2026-12-23": 50 } },
      { day: day("2026-12-22"), total: 180, due: { "2026-12-23": 50 } },
    ]);
    expect(total(ads)).toBe(380);
    expect(ads.get(day("2026-12-21"))).toBeCloseTo(40);
    expect(ads.get(day("2026-12-20"))).toBeCloseTo(10);
  });

  it("spreads Amazon spend from a campaign's start, then between reads, with GST", () => {
    const { byDay, undated } = amazonAds([
      { campaign: "new", day: day("2026-12-11"), spend: 100, start: "2026-12-10" },
      { campaign: "new", day: day("2026-12-13"), spend: 300, start: "2026-12-10" },
      { campaign: "old", day: day("2026-12-11"), spend: 1000, start: "2026-08-01" },
    ]);
    expect(byDate(byDay)).toEqual({ "2026-12-10": 59, "2026-12-11": 59, "2026-12-12": 118, "2026-12-13": 118 });
    expect(undated).toBe(1180);
  });
});

describe("money settled", () => {
  const row = (platform: "meesho" | "amazon", kind: "pay-day" | "pay-transfer" | "pay-read", key: string, data: object) =>
    ({ firm: "One", platform, kind, key, data: JSON.stringify(data), at: "2026-12-20T00:00:00Z" });

  it("adds paid amounts in the dates, once per payout type, without negative ones", () => {
    const facts = [
      row("amazon", "pay-day", "2026-12-18#NODAL", { state: "paid", net: 300 }), row("amazon", "pay-transfer", "2026-12-18#NODAL", { net: 300 }),
      row("amazon", "pay-transfer", "2026-12-18#PAYABLE", { net: 100 }), row("amazon", "pay-day", "2026-12-11#NODAL", { state: "paid", net: -50 }),
      row("amazon", "pay-day", "2026-11-01#NODAL", { state: "paid", net: 900 }), row("amazon", "pay-day", "2026-12-25#NODAL", { state: "upcoming", net: 70 }),
      row("meesho", "pay-day", "2026-12-15", { state: "paid", net: 40 }), row("meesho", "pay-day", "2026-12-28", { state: "upcoming", net: 80 }),
    ];
    expect(settledFrom(facts, "2026-12-01", "2026-12-31", "2026-12-22")).toEqual([
      { firm: "One", platform: "Meesho", amount: 40, complete: true }, { firm: "One", platform: "Amazon", amount: 400, complete: false },
    ]);
    const complete = (...types: string[]) => settledFrom([...facts, ...types.map((t) => row("amazon", "pay-read", t, { from: "2026-10-16" }))], "2026-12-01", "2026-12-31", "2026-12-22")[1]!.complete;
    expect(complete("NODAL")).toBe(false);
    expect(complete("NODAL", "PAYABLE")).toBe(true);
  });
});

describe("what a sync saves for profit", () => {
  it("reads Flipkart's service charges and what is already on its way", () => {
    const sum = (amount: string, event: string | null) => ({ event, bifurcation_details: { service: { services: { total: amount } } } });
    const facts = readFacts("https://seller.flipkart.com/napi/payments/fetchOutstandingPaymentDetails", "https://seller.flipkart.com/", {
      total: 500, remaining: 100, payments: [{ payment_date: "2026-12-23", total_amount: 100 }, { payment_date: "2026-12-25", total_amount: 0 }],
      bifurcation_summary_list: [sum("-40.50", "PAYOUT_TRIGGERED"), { event: "HOLIDAY", bifurcation_details: null }, sum("-10.00", null), sum("-50.50", null)],
    });
    expect(facts.find((f) => f.kind === "service-charges")?.data).toEqual({ total: 50.5, due: { "2026-12-23": 40.5 } });
  });

  it("reads Amazon's last transfer of each payout type", () => {
    const transfer = (accountType: string, amount: number) => ({
      accountGroup: { accountType }, amount: { amount }, fundTransferDateMessage: { substitutions: { transferDate: { dateEpochMillis: Date.parse("2026-12-18T10:00:00Z") } } },
    });
    const facts = readFacts("https://sellercentral.amazon.in/payments/api/fund-transfer?x=1", "https://sellercentral.amazon.in/payments", [transfer("NODAL", 300), transfer("PAYABLE", 100)]);
    expect(facts.map((f) => [f.kind, f.key, f.data.net])).toEqual([["pay-transfer", "2026-12-18#NODAL", 300], ["pay-transfer", "2026-12-18#PAYABLE", 100]]);
  });
});
