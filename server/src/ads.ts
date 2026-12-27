import { listFirms } from "./config.js";
import { formatSheetDate } from "./dates.js";
import { indiaToday, type Fact, type FactRow } from "./market-facts.js";
import { amazonAds, flipkartNewCharges, GST, meeshoAds, ORDERS_SINCE, type ByDay } from "./profit.js";
import { dayNumber, VALUE } from "./today.js";

/**
 * The Ads tab: what ads cost each day (18% GST included) beside the orders placed
 * that day, for each firm and marketplace. Days are dates in India; the page adds
 * them up into weeks and months.
 *
 * - Meesho gives running totals per campaign, read several times a day. A day's
 *   spend is the total at its end less the total at its start. Days before those
 *   reads began come from the payouts the ads were taken from (`meeshoAds`).
 * - Flipkart gives only service charges, most likely ads. New ones count on the
 *   day they show up; what was there at the first read has no date (`undated`).
 * - Amazon's campaign spend is shared evenly over the days between reads.
 */

const DAY = 86_400_000;
const INDIA = 19_800_000;
/** Twelve months, this one included. */
const MONTHS = 12;
const isoDay = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / DAY;
const toIso = (n: number) => new Date(n * DAY).toISOString().slice(0, 10);
const round = (n: number) => Math.round(n * 100) / 100 || 0;
/** When a day starts in India, in milliseconds. */
const startOf = (day: number) => day * DAY - INDIA;

export interface CampaignDay {
  firm: string;
  campaign: string;
  day: string;
  start: string;
  first_at: string; first_spend: number; first_orders: number; first_sales: number;
  last_at: string; last_spend: number; last_orders: number; last_sales: number;
}

/** Keeps the first and last totals of each Meesho campaign on the day they were read. Reading an older response again is safe. */
export async function saveCampaignDays(db: D1Database, firm: string, facts: Fact[], at: string): Promise<void> {
  const campaigns = facts.filter((f) => f.platform === "meesho" && f.kind === "ads-campaign");
  if (!campaigns.length) return;
  const day = indiaToday(Date.parse(at));
  const parts = ["at", "spend", "orders", "sales"];
  const save = db.prepare(
    `INSERT INTO ad_campaign_days (firm, campaign, day, start, first_at, first_spend, first_orders, first_sales, last_at, last_spend, last_orders, last_sales)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?5, ?6, ?7, ?8)
     ON CONFLICT (firm, campaign, day) DO UPDATE SET
       ${parts.map((p) => `first_${p} = CASE WHEN excluded.first_at < first_at THEN excluded.first_${p} ELSE first_${p} END`).join(", ")},
       ${parts.map((p) => `last_${p} = CASE WHEN excluded.last_at >= last_at THEN excluded.last_${p} ELSE last_${p} END`).join(", ")}`,
  );
  await db.batch(campaigns.map(({ key, data }) =>
    save.bind(firm, key, day, String(data.start ?? ""), at, Number(data.spend) || 0, Number(data.orders) || 0, Number(data.revenue) || 0)));
}

/** Spend before GST, orders and sales of one day. */
export type Totals = [spend: number, orders: number, sales: number];

/**
 * One firm's campaigns by day, from `from` on: the first day read from its start.
 * A total at midnight is taken on a straight line between the reads around it.
 */
export function campaignSpend(rows: CampaignDay[]): { from: number; to: number; byCampaign: Map<string, Map<number, Totals>> } | null {
  if (!rows.length) return null;
  const tracked = Math.min(...rows.map((r) => isoDay(r.day)));
  const from = tracked + 1, to = Math.max(...rows.map((r) => isoDay(r.day)));
  const byCampaign = new Map<string, Map<number, Totals>>();
  for (const id of new Set(rows.map((r) => r.campaign))) {
    const mine = rows.filter((r) => r.campaign === id).sort((a, b) => a.day.localeCompare(b.day));
    const reads = mine.flatMap((r): { at: number; v: Totals }[] => [
      { at: Date.parse(r.first_at), v: [r.first_spend, r.first_orders, r.first_sales] },
      { at: Date.parse(r.last_at), v: [r.last_spend, r.last_orders, r.last_sales] },
    ]);
    // One that began after the reads did had spent nothing before its first day; an older one's earlier spend has no date.
    const began = mine[0]!.start ? isoDay(mine[0]!.start) : NaN;
    if (began >= from) reads.unshift({ at: Math.min(startOf(began), reads[0]!.at), v: [0, 0, 0] });
    const totalAt = (at: number): Totals => {
      const next = reads.findIndex((r) => r.at >= at);
      if (next === 0) return reads[0]!.v;
      if (next < 0) return reads[reads.length - 1]!.v;
      const a = reads[next - 1]!, b = reads[next]!, part = b.at > a.at ? (at - a.at) / (b.at - a.at) : 1;
      const [spend, orders, sales] = a.v.map((v, i) => v + (b.v[i]! - v) * part) as Totals;
      return [spend, Math.round(orders), sales];
    };
    const days = new Map<number, Totals>();
    for (let d = from; d <= to; d++) {
      const before = totalAt(startOf(d)), after = totalAt(startOf(d + 1));
      const used = after.map((v, i) => round(v - before[i]!)) as Totals;
      if (used.some((v) => v !== 0)) days.set(d, used);
    }
    if (days.size) byCampaign.set(id, days);
  }
  return { from, to, byCampaign };
}

export async function adsReport(db: D1Database, today = indiaToday()) {
  const to = isoDay(today);
  const first = isoDay(toIso(Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - MONTHS, 1) / DAY));
  const ordersFrom = Math.max(first, dayNumber(ORDERS_SINCE)!);
  const dates = JSON.stringify(Array.from({ length: to - ordersFrom + 1 }, (_, i) => formatSheetDate((ordersFrom + i) * DAY)));
  const [{ results: orders }, { results: reads }, { results: facts }, firms] = await Promise.all([
    db.prepare(
      `SELECT order_date AS date, firm, platform, COUNT(*) AS orders, SUM(CASE WHEN status IS NOT 'Cancelled' THEN ${VALUE} END) AS value
       FROM orders WHERE order_date IN (SELECT value FROM json_each(?1)) GROUP BY order_date, firm, platform`,
    ).bind(dates).all<{ date: string; firm: string; platform: string; orders: number; value: number | null }>(),
    // The day before the first one gives the totals it starts from.
    db.prepare("SELECT * FROM ad_campaign_days WHERE day >= ?1").bind(toIso(first - 1)).all<CampaignDay>(),
    db.prepare(
      `SELECT * FROM market_facts WHERE kind IN ('service-charges', 'ad-spend') OR (platform = 'meesho' AND kind IN ('pay-day', 'ads-campaign'))`,
    ).all<FactRow>(),
    listFirms(db),
  ]);
  const parsed = facts.map((f) => ({ ...f, data: JSON.parse(f.data) as Record<string, unknown> }));

  // [ads, orders, value, orders from ads, sales from ads] by firm, marketplace and day.
  const cells = new Map<string, { firm: string; platform: string; days: Record<string, number[]> }>();
  const put = (firm: string, platform: string, day: number, at: number, amount: number) => {
    if (day < first || day > to || !amount) return;
    const key = `${firm}\n${platform}`;
    if (!cells.has(key)) cells.set(key, { firm, platform, days: {} });
    const cell = (cells.get(key)!.days[toIso(day)] ??= [0, 0, 0, 0, 0]);
    cell[at] = round(cell[at]! + amount);
  };
  const putAds = (firm: string, platform: string, byDay: ByDay, before = Infinity) => {
    for (const [day, amount] of byDay) if (day < before) put(firm, platform, day, 0, amount);
  };

  for (const o of orders) {
    const day = dayNumber(o.date)!;
    put(o.firm, o.platform, day, 1, o.orders);
    put(o.firm, o.platform, day, 2, o.value ?? 0);
  }

  const campaigns: { firm: string; name: string; status: string; budget: number; daily: boolean; days: Record<string, Totals> }[] = [];
  /** Each firm's first day with real Meesho figures, and when they were last read. */
  const meesho: { firm: string; from: string; readAt: string }[] = [];
  const undated = { flipkart: 0, flipkartSince: null as string | null, amazon: 0 };
  for (const { name: firm } of firms) {
    const of = (platform: string, kind: string) => parsed.filter((f) => f.firm === firm && f.platform === platform && f.kind === kind);

    const mine = reads.filter((r) => r.firm === firm);
    const spend = campaignSpend(mine);
    putAds(firm, "Meesho", meeshoAds(of("meesho", "pay-day").map((r) => ({
      date: r.key, state: String(r.data.state), net: Number(r.data.net) || 0, ads: Number(r.data.ads) || 0,
    }))).byDay, spend?.from);
    if (spend) {
      meesho.push({ firm, from: toIso(spend.from), readAt: mine.reduce((a, r) => (r.last_at > a ? r.last_at : a), "") });
      const known = new Map(of("meesho", "ads-campaign").map((r) => [r.key, r.data]));
      for (const [id, byDay] of spend.byCampaign) {
        const c = known.get(id) ?? {}, days: Record<string, Totals> = {};
        for (const [day, [amount, count, sales]] of byDay) {
          if (day < first || day > to) continue;
          put(firm, "Meesho", day, 0, amount * GST);
          put(firm, "Meesho", day, 3, count);
          put(firm, "Meesho", day, 4, sales);
          days[toIso(day)] = [round(amount * GST), count, sales];
        }
        campaigns.push({ firm, name: String(c.name || id), status: String(c.status ?? ""), budget: Number(c.budget) || 0, daily: c.daily === true, days });
      }
    }

    const flipkart = of("flipkart", "service-charges").map((r) => ({
      day: isoDay(r.key), total: Number(r.data.total) || 0, due: (r.data.due ?? {}) as Record<string, number>,
    })).sort((a, b) => a.day - b.day);
    putAds(firm, "Flipkart", flipkartNewCharges(flipkart));
    if (flipkart[0]) {
      undated.flipkart = round(undated.flipkart + flipkart[0].total);
      const since = toIso(flipkart[0].day);
      if (!undated.flipkartSince || since < undated.flipkartSince) undated.flipkartSince = since;
    }

    const amazon = amazonAds(of("amazon", "ad-spend").map((r) => ({
      campaign: r.key.slice(11), day: isoDay(r.key.slice(0, 10)), spend: Number(r.data.spend) || 0, start: String(r.data.start ?? ""),
    })));
    putAds(firm, "Amazon", amazon.byDay);
    undated.amazon = round(undated.amazon + amazon.undated);
  }

  return { today, first: toIso(first), ordersFrom: toIso(ordersFrom), firms: firms.map((f) => f.name), cells: [...cells.values()], campaigns, meesho, undated };
}
