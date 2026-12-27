import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { adsReport, campaignSpend, saveCampaignDays, type CampaignDay } from "../src/ads.js";
import type { Fact } from "../src/market-facts.js";
import { flipkartCharges, flipkartNewCharges } from "../src/profit.js";

const migration = readFileSync(new URL("../migrations/0039_ad_campaign_days.sql", import.meta.url), "utf8");
/** Just enough of D1 over node:sqlite for these tests. */
function fakeD1() {
  const sql = new DatabaseSync(":memory:");
  sql.exec(`CREATE TABLE captures (id INTEGER PRIMARY KEY, firm TEXT, api_url TEXT, body TEXT, created_at TEXT);
    CREATE TABLE firms (name TEXT, sheet_tab TEXT, store_id TEXT, flipkart_account TEXT, amazon_account TEXT, active INTEGER);
    CREATE TABLE market_facts (firm TEXT, platform TEXT, kind TEXT, key TEXT, data TEXT, at TEXT);
    CREATE TABLE orders (firm TEXT, platform TEXT, order_date TEXT, status TEXT, price REAL, qty INTEGER);
    INSERT INTO firms (name, sheet_tab, active) VALUES ('A', 'A', 1);`);
  const statement = (query: string, values: unknown[] = []) => ({
    bind: (...v: unknown[]) => statement(query, v),
    all: async () => ({ results: sql.prepare(query).all(...(values as never[])) }),
    run: async () => { sql.prepare(query).run(...(values as never[])); },
  });
  const db = {
    prepare: (q: string) => statement(q),
    batch: async (list: { run: () => Promise<unknown> }[]) => { for (const s of list) await s.run(); },
  } as unknown as D1Database;
  return { sql, db };
}
const isoDay = (iso: string) => Date.parse(iso) / 86_400_000;
const fact = (spend: number, orders = 0, revenue = 0, start = "2026-12-01"): Fact => ({ platform: "meesho", kind: "ads-campaign", key: "1", data: { spend, orders, revenue, start } });
const row = (day: string, first: [string, number], last: [string, number], start = "2026-11-01"): CampaignDay => ({
  firm: "A", campaign: "1", day, start, first_at: first[0], first_spend: first[1], first_orders: 0, first_sales: 0, last_at: last[0], last_spend: last[1], last_orders: 0, last_sales: 0,
});

describe("ads by day", () => {
  it("keeps the first and last totals of a day, whatever order they are read in", async () => {
    const { sql, db } = fakeD1();
    sql.exec(migration);
    // 18:40 UTC is already the next day in India.
    for (const [at, spend] of [["2026-12-10T10:00:00Z", 200], ["2026-12-10T04:00:00Z", 100], ["2026-12-10T07:00:00Z", 150], ["2026-12-10T18:40:00Z", 300]] as const) await saveCampaignDays(db, "A", [fact(spend)], at);
    expect(sql.prepare("SELECT day, first_spend, last_spend FROM ad_campaign_days ORDER BY day").all().map((r) => ({ ...r })))
      .toEqual([{ day: "2026-12-10", first_spend: 100, last_spend: 200 }, { day: "2026-12-11", first_spend: 300, last_spend: 300 }]);
  });

  it("splits spend at midnight in India, between the reads around it", () => {
    const got = campaignSpend([
      row("2026-12-08", ["2026-12-08T04:00:00Z", 900], ["2026-12-08T18:00:00Z", 1000]),
      row("2026-12-09", ["2026-12-08T19:00:00Z", 1010], ["2026-12-09T18:30:00Z", 1100]),
      row("2026-12-10", ["2026-12-10T06:00:00Z", 1150], ["2026-12-10T08:00:00Z", 1180]),
    ])!;
    expect(got.from).toBe(isoDay("2026-12-09"));
    // Midnight falls halfway between 1000 and 1010; today counts up to its last read.
    expect([...got.byCampaign.get("1")!].map(([d, v]) => [d - got.from, v[0]])).toEqual([[0, 95], [1, 80]]);
  });

  it("counts a new campaign from nothing, and leaves out what an older one had spent before its first read", () => {
    const base = { ...row("2026-12-08", ["2026-12-08T04:00:00Z", 5], ["2026-12-08T18:00:00Z", 5]), campaign: "0" };
    const late = (start: string) => campaignSpend([base, row("2026-12-10", ["2026-12-10T06:30:00Z", 100], ["2026-12-10T18:30:00Z", 130], start)])!.byCampaign.get("1")!;
    expect([...late("2026-12-10").values()].map((v) => v[0])).toEqual([130]);
    expect([...late("2026-08-01").values()].map((v) => v[0])).toEqual([30]);
  });

  it("shares a first Flipkart total over a month for profit, and leaves it out of new charges", () => {
    const reads = [{ day: 100, total: 3000, due: {} }, { day: 102, total: 3090, due: {} }];
    expect([...flipkartNewCharges(reads)]).toEqual([[101, 45], [102, 45]]);
    expect([...flipkartCharges(reads).values()].reduce((a, b) => a + b)).toBeCloseTo(3090);
  });

  it("fills past days from saved lists, and reports cost with GST beside orders", async () => {
    const { sql, db } = fakeD1();
    const list = (at: string, spend: number, orders: number) => sql.prepare("INSERT INTO captures (firm, api_url, body, created_at) VALUES ('A', 'https://x/fetch-campaign-list', ?, ?)")
      .run(JSON.stringify({ data: { campaigns: [{ campaign_id: 1, start_date: "2026-12-01T00:00:00+05:30", perf_details: { budget_utilised: spend, order_count: orders, revenue: orders * 500 } }] } }), at);
    list("2026-12-08T18:30:00Z", 100, 1); list("2026-12-08T10:00:00Z", 90, 1); list("2026-12-09T18:29:00Z", 200, 3);
    sql.exec("INSERT INTO captures (firm, api_url, body, created_at) VALUES ('A', 'https://x/fetch-campaign-list', 'not json', '2026-12-09T01:00:00Z')");
    sql.exec(migration);
    sql.exec(`INSERT INTO orders VALUES ('A', 'Meesho', '09-Dec-2026', 'Shipped', 500, 2), ('A', 'Meesho', '09-Dec-2026', 'Cancelled', 500, 1);
      INSERT INTO market_facts VALUES ('A', 'meesho', 'pay-day', '2026-12-10', '{"state":"paid","net":1,"ads":50}', ''), ('A', 'meesho', 'pay-day', '2026-12-11', '{"state":"paid","net":1,"ads":70}', ''),
        ('A', 'flipkart', 'service-charges', '2026-12-08', '{"total":3000,"due":{}}', '');`);
    const r = await adsReport(db, "2026-12-09");
    expect(r.ordersFrom).toBe("2026-12-02");
    // The 8th is from the payout of the 10th; from the 9th on, the campaign totals win over the payout.
    expect(r.cells).toEqual([{ firm: "A", platform: "Meesho", days: { "2026-12-08": [50, 0, 0, 0, 0], "2026-12-09": [118, 2, 1000, 2, 1000] } }]);
    expect(r.campaigns[0]!.days).toEqual({ "2026-12-09": [118, 2, 1000] });
    expect(r.undated).toEqual({ flipkart: 3000, flipkartSince: "2026-12-08", amazon: 0 });
  });
});
