import { describe, expect, it } from "vitest";
import { groupFacts, readFacts, type FactRow } from "../src/market-facts.js";

const PANEL = "https://supplier.meesho.com/panel/v3/new";
const api = (call: string) => `https://supplier.meesho.com/api/x/${call}`;

describe("Marketplace facts", () => {
  it("reads stock counts and the out-of-stock products", () => {
    const counts = readFacts(api("fetchTabCountV2"), PANEL, { counts: [{ key: "blocked", value: 360 }] });
    expect(counts).toEqual([{ platform: "meesho", kind: "stock-count", key: "blocked", data: { value: 360 } }]);
    const out = readFacts(api("fetchOutStockV2Catalogs"), PANEL, {
      catalogs: [{ products: [{ id: 1, variation_id: 2, style_id: "K-1", inventory: 0, out_of_stock_since: 13, meesho_price: 799 }, { id: 3, inventory: 5 }] }],
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ key: "1:2", data: { sku: "K-1", days: 13, price: 799 } });
  });

  it("reads payout days, telling paid from upcoming", () => {
    const body = { daywisePayments: [{ date: "2026-12-07", netAmount: 1388.41, netOrderAmount: 4244.53, netPlatformRecovery: { adsCost: -2856.12 } }] };
    expect(readFacts(api("upcoming-payments"), PANEL, body)[0]).toMatchObject({
      kind: "pay-day", key: "2026-12-07", data: { state: "upcoming", net: 1388.41, ads: 2856.12, other: 0 },
    });
    expect(readFacts(api("all-payments"), `${PANEL}/payouts/x/payments/previous-payments`, body)[0]!.data.state).toBe("paid");
    expect(readFacts(api("all-payments"), `${PANEL}/payouts/x/payments`, body)).toEqual([]);
    expect(readFacts(api("upcoming-payments"), "https://example.com/", body)).toEqual([]);
  });

  it("reads ad campaigns", () => {
    const facts = readFacts(api("fetch-campaign-list"), PANEL, {
      data: { campaigns: [{ campaign_id: 9, campaign_name: "Sale", status: "LIVE", budget_type: "DAILY_BUDGET", total_budget: 1000, perf_details: { budget_utilised: 568.56, revenue: 7573, order_count: 7, roi: 13.32 } }] },
    });
    expect(facts[0]).toMatchObject({ key: "9", data: { name: "Sale", daily: true, spend: 568.56, orders: 7, roi: 13.32 } });
  });

  it("drops out-of-stock rows left over from an earlier read", () => {
    const row = (kind: FactRow["kind"], key: string, data: object, at: string): FactRow => ({ firm: "A", platform: "meesho", kind, key, data: JSON.stringify(data), at });
    const [a] = groupFacts([
      row("stock-count", "out_of_stock", { value: 1 }, "2026-12-07T10:00:00Z"),
      row("stock-out", "old", { sku: "old" }, "2026-12-06T10:00:00Z"),
      row("stock-out", "new", { sku: "new" }, "2026-12-07T10:00:00Z"),
    ]);
    expect(a!.outOfStock).toEqual([{ sku: "new" }]);
  });

  const FK = "https://seller.flipkart.com/index.html#dashboard";
  const AZ = "https://sellercentral.amazon.in";

  it("reads Flipkart stock, payments and campaigns", () => {
    expect(readFacts("/napi/listing/listingsCountForStates", FK, { listings_count: { ACTIVE: 1173, INACTIVE: 0 } }).map((f) => [f.key, f.data.value]))
      .toEqual([["live", 1173], ["paused", 0]]);
    const pay = readFacts("/napi/payments/fetchOutstandingPaymentDetails", FK, {
      payments: [{ payment_date: "2026-12-09", total_amount: 0 }],
      bifurcation_summary_list: [{ aggr_amount: { total: "-1955.63" } }],
      total: -1143.28,
    });
    expect(pay.map((f) => [f.kind, f.key, f.data.net])).toEqual([["pay-day", "2026-12-09", -1955.63], ["pay-total", "outstanding", -1143.28]]);
    const ads = readFacts("https://seller.flipkart.com/fed-ads/api", FK, {
      data: { getData: { businessAccount: { adAccount: { campaignList: { list: [{ id: "X", name: "PLA", status: "DAILY_BUDGET_MET", budget: 300, budgetType: "DAILY_BUDGET", metricsInfo: { cost: 1101, totalConvertedRevenue: 821, totalConvertedUnits: 1 } }] } } } } },
    });
    const [card] = groupFacts(ads.map((f) => ({ ...f, firm: "A", data: JSON.stringify(f.data), at: "2026-12-07T10:00:00Z" })));
    expect(card!.summary).toMatchObject({ spend: 1101, revenue: 821, orders: 1, roi: 0.75 });
  });

  it("reads Amazon stock by the page's filter", () => {
    const body = { data: { listingsV2: { count: 191, listings: [{ coreListingFields: { sku: "S1" }, listingData: { title: "Saree" }, status: { status: "OUT_OF_STOCK" }, offers: [{ price: { price: { amount: "2,699.00" } } }] }] } } };
    const url = `${AZ}/amazonsell/manage-products?listingStatus=OutOfStock`;
    expect(readFacts(`${AZ}/myinventory/gql`, url, body)).toMatchObject([{ key: "out_of_stock", data: { value: 191 } }, { key: "S1", data: { price: 2699 } }]);
    expect(readFacts(`${AZ}/myinventory/gql`, `${AZ}/amazonsell/manage-products`, body)).toEqual([]);
    const old = `${AZ}/myinventory/inventory?status=all&listingStatus=Active`;
    expect(readFacts(`${AZ}/myinventory/gql`, old, body).map((f) => f.key)).toEqual(["total"]);
  });

  it("reads Amazon balances and payouts", () => {
    const page = `${AZ}/payments/dashboard/index.html`;
    expect(readFacts("/payments/api/balances/Total", page, [{ amount: { amount: 1430.24 } }, { amount: { amount: 15387.68 } }])[0])
      .toMatchObject({ kind: "pay-total", key: "balance", data: { net: 16817.92 } });
    const days = readFacts("/payments/api/groups/?accountType=x", page, {
      financialEventGroups: [
        { accountGroup: { accountType: "NODAL" }, financialEventGroupMetadata: { status: "Closed", groupEndTime: 1796355908061 }, totalAmount: { amount: 3095.53 } },
        { financialEventGroupMetadata: { status: "Open" }, fundTransferInformations: [], totalAmount: { amount: 1 } },
      ],
    });
    expect(days).toMatchObject([{ key: "2026-12-04#NODAL", data: { state: "paid", net: 3095.53 } }]);
  });

  it("reads Amazon ad campaigns from the ads site", () => {
    const facts = readFacts("/a9g-api-gateway/campaign-manager/retrieveReport", "https://advertising.amazon.in/campaign-manager/all-campaigns", {
      report: { data: [{ campaignId: "A1", campaignName: "Auto", saStatusName: "CAMPAIGN_OUT_OF_BUDGET", campaignBudgetAmount: 50, campaignBudgetType: "DAILY", startDate: "2026-12-04T07:47:41.000Z", spend: 605.68, sales: 809.52, orders: 1, roas: 1.3365 }, { campaignId: "A2" }] },
    });
    expect(facts).toHaveLength(1);
    expect(facts[0]).toMatchObject({ platform: "amazon", data: { status: "OUT_OF_BUDGET", start: "2026-12-04", spend: 605.68, roi: 1.34, daily: true } });
  });
});
