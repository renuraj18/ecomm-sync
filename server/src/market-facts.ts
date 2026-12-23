import { listFirms, type Firm } from "./config.js";

/**
 * Stock, payments and ads on each marketplace: summary figures as the seller
 * panel itself shows them, kept as one row per figure (`market_facts`).
 * Nothing here is per order and nothing reaches the Google Sheet.
 */

export type Platform = "meesho" | "flipkart" | "amazon";
export interface Fact {
  platform: Platform;
  kind: "stock-count" | "stock-out" | "pay-day" | "pay-total" | "pay-cards" | "ads-summary" | "ads-campaign"
    // For the profit page, kept per day they were read (see `dated`), and Amazon's bank transfers.
    | "service-charges" | "ad-spend" | "pay-transfer"
    // From which date a site's own list of past payouts has been read (Amazon: per payout type).
    | "pay-read";
  key: string;
  data: Record<string, unknown>;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const list = (v: unknown): Obj[] => (Array.isArray(v) ? v.map(obj) : []);
const num = (v: unknown): number => (Number.isFinite(Number(v)) ? Number(v) : 0);
const str = (v: unknown): string => (typeof v === "string" || typeof v === "number" ? String(v).trim() : "");
const money = (v: number) => Math.round(v * 100) / 100 || 0;
/** An epoch time in milliseconds as the date in India. */
const indiaDate = (ms: unknown): string => (typeof ms === "number" && ms > 0 ? new Date(ms + 19_800_000).toISOString().slice(0, 10) : "");
const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);
/** "Nov 25,2026" as 2026-11-25. */
const monthDate = (v: string): string => {
  const m = v.match(/^([A-Z][a-z]{2}) (\d{1,2}), ?(\d{4})$/);
  const month = m ? "JanFebMarAprMayJunJulAugSepOctNovDec".indexOf(m[1]!) / 3 : -1;
  return m && Number.isInteger(month) && month >= 0 ? `${m[3]}-${String(month + 1).padStart(2, "0")}-${m[2]!.padStart(2, "0")}` : "";
};
type Reading = Omit<Fact, "platform">;
const count = (key: string, value: unknown): Reading[] => (typeof value === "number" ? [{ kind: "stock-count", key, data: { value } }] : []);

/** The last part of an address: which of the panel's calls this is. */
const callOf = (apiUrl: string) => apiUrl.split("?")[0]!.replace(/\/+$/, "").split("/").pop() ?? "";

function meesho(apiUrl: string, pageUrl: string, body: unknown): Reading[] {
  const root = obj(body);
  const data = obj(root.data);
  switch (callOf(apiUrl)) {
    case "fetchTabCountV2":
    case "fetchActiveTabFilterV2Count":
      return list(root.counts).flatMap((c) => {
        const key = MEESHO_COUNTS[str(c.key)];
        return key ? count(key, num(c.value)) : [];
      });

    case "fetchOutStockV2Catalogs":
      return list(root.catalogs).flatMap((catalog) =>
        list(catalog.products)
          .filter((p) => p.inventory === 0 && str(p.id))
          .map((p): Reading => ({
            kind: "stock-out",
            key: `${str(p.id)}:${str(p.variation_id)}`,
            data: {
              sku: str(p.style_id) || str(p.sku_id),
              name: str(p.name),
              size: str(p.variation),
              image: str(p.image_url),
              price: num(p.meesho_price) || null,
              days: typeof p.out_of_stock_since === "number" ? p.out_of_stock_since : null,
            },
          })),
      );

    case "upcoming-payments":
    case "previous-payments":
    case "all-payments": {
      const call = callOf(apiUrl);
      const state = call === "upcoming-payments" || /due-payment/.test(pageUrl) ? "upcoming"
        : call === "previous-payments" || /previous-payments/.test(pageUrl) ? "paid" : null;
      if (!state) return [];
      return list(root.daywisePayments)
        .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(str(d.date)))
        .map((d): Reading => {
          const ads = money(-num(obj(d.netPlatformRecovery).adsCost));
          const net = money(num(d.netAmount));
          const orders = money(num(d.netOrderAmount));
          return { kind: "pay-day", key: str(d.date), data: { state, net, orders, ads, other: money(net - orders + ads) } };
        });
    }

    case "upcoming-total-amount":
    case "previous-total-amount":
      if (typeof root.netAmount !== "number") return [];
      return [{ kind: "pay-total", key: callOf(apiUrl).startsWith("upcoming") ? "upcoming" : "paid", data: { net: money(root.netAmount) } }];

    case "other-overview-cards": {
      const ads = obj(root.adsCost);
      const other = obj(root.deductionAndCompensation);
      if (!root.adsCost) return [];
      return [{
        kind: "pay-cards",
        key: "",
        data: {
          ads: money(-num(ads.total_ads_cost)),
          adsPending: money(-num(ads.amount_pending)),
          claims: money(num(other.total_claim)),
          penalty: money(-num(other.total_penalty)),
          recovery: money(-num(other.total_recovery)),
          from: str(ads.from_date),
          to: str(ads.to_date),
        },
      }];
    }

    case "fetch-overall-performance":
      if (typeof data.total_budget_utilized !== "number") return [];
      return [{
        kind: "ads-summary",
        key: "",
        data: {
          spend: money(data.total_budget_utilized),
          revenue: money(num(data.total_revenue)),
          orders: num(data.total_orders),
          clicks: num(data.total_clicks),
          views: num(data.total_views),
          roi: num(data.roi),
        },
      }];

    case "fetch-campaign-list":
      return list(data.campaigns)
        .filter((c) => str(c.campaign_id))
        .map((c): Reading => {
          const p = obj(c.perf_details);
          return {
            kind: "ads-campaign",
            key: str(c.campaign_id),
            data: {
              name: str(c.campaign_name),
              status: str(c.status),
              budget: num(c.total_budget),
              daily: str(c.budget_type) === "DAILY_BUDGET",
              start: str(c.start_date).slice(0, 10),
              end: str(c.end_date).slice(0, 10),
              catalogs: num(c.catalog_count),
              spend: money(num(p.budget_utilised)),
              revenue: money(num(p.revenue)),
              orders: num(p.order_count),
              roi: num(p.roi),
              cpo: money(num(p.cpo)),
            },
          };
        });

    default:
      return [];
  }
}

const MEESHO_COUNTS: Record<string, string> = {
  all_stock: "live", out_of_stock: "out_of_stock", low_stock: "low_stock",
  activation_pending: "pending", blocked: "blocked", paused: "paused",
};

const FLIPKART_STATES: Record<string, string> = {
  ACTIVE: "live", READY_FOR_ACTIVATION: "pending", INACTIVATED_BY_FLIPKART: "blocked", INACTIVE: "paused",
};

function flipkart(apiUrl: string, body: unknown): Reading[] {
  const root = obj(body);
  switch (callOf(apiUrl)) {
    case "listingsCountForStates":
      return Object.entries(FLIPKART_STATES).flatMap(([state, key]) => count(key, obj(root.listings_count)[state]));

    case "getAllStates":
      return [...count("low_stock", obj(root.low_stock).sku_ids), ...count("out_of_stock", obj(root.out_of_stock).sku_ids)];

    case "fetchOutstandingPaymentDetails":
    case "fetchLastPaymentDetails": {
      const upcoming = callOf(apiUrl) === "fetchOutstandingPaymentDetails";
      // For coming dates the amounts, negative ones included, are listed alongside in the same order.
      const sums = list(root.bifurcation_summary_list);
      const days = list(root.payments).flatMap((p, i): Reading[] => {
        const date = str(p.payment_date);
        if (!isDate(date)) return [];
        const net = money(num(upcoming ? (obj(sums[i]?.aggr_amount).total ?? p.total_amount) : p.total_amount));
        return [{ kind: "pay-day", key: date, data: { state: upcoming ? "upcoming" : "paid", net } }];
      });
      if (upcoming && typeof root.total === "number") days.push({ kind: "pay-total", key: "outstanding", data: { net: money(root.total) } });
      const services = (sum: Obj | undefined) => money(-num(obj(obj(obj(obj(sum).bifurcation_details).service).services).total));
      if (upcoming && obj(sums.at(-1)?.bifurcation_details).service) {
        // The last sum is the total. `due` holds the charges of payouts already on their way, by payout date.
        const due = Object.fromEntries(list(root.payments).flatMap((p, i) =>
          sums[i]?.event === "PAYOUT_TRIGGERED" && isDate(str(p.payment_date)) ? [[str(p.payment_date), services(sums[i])]] : []));
        days.push({ kind: "service-charges", key: "", data: { total: services(sums.at(-1)), due } });
      }
      return days;
    }

    case "graphql": {
      // The bank payouts themselves. Prepaid and postpaid orders are paid apart on the same day; a day
      // whose balance was below zero, or a holiday, is listed without an amount.
      const byDate = new Map<string, number>();
      for (const row of list(obj(obj(root.data).payments_fetchPreviousPaymentTableData).data)) {
        const date = monthDate(str(row.payment_date));
        if (!date) continue;
        const sent = row.event === "PAYOUT_TRIGGERED" && !/fail|reject|return|cancel/i.test(str(row.settlement_status));
        byDate.set(date, (byDate.get(date) ?? 0) + (sent ? num(row.transfer_amount) : 0));
      }
      const days = [...byDate].map(([key, net]): Reading => ({ kind: "pay-day", key, data: { state: "paid", net: money(net) } }));
      if (days.length) days.push({ kind: "pay-read", key: "", data: { from: [...byDate.keys()].sort()[0] } });
      return days;
    }

    case "api": {
      if (!apiUrl.includes("/fed-ads/")) return [];
      const account = obj(obj(obj(obj(root.data).getData).businessAccount).adAccount);
      return list(obj(account.campaignList).list)
        .filter((c) => str(c.id))
        .map((c): Reading => {
          const m = obj(c.metricsInfo);
          const spend = money(num(m.cost));
          const orders = num(m.totalConvertedUnits);
          return {
            kind: "ads-campaign",
            key: str(c.id),
            data: {
              name: str(c.name),
              status: str(c.status),
              budget: num(c.budget),
              daily: str(c.budgetType) === "DAILY_BUDGET",
              start: indiaDate(c.startDate),
              spend,
              revenue: money(num(m.totalConvertedRevenue)),
              orders,
              views: num(m.views),
              clicks: num(m.clicks),
              roi: money(num(m.roi)),
              cpo: orders ? money(spend / orders) : 0,
            },
          };
        });
    }

    default:
      return [];
  }
}

/** The campaign table on Amazon's ads site. Other reports there have rows without a campaign name. */
function amazonCampaigns(body: unknown): Reading[] {
  return list(obj(obj(body).report).data)
    .filter((c) => str(c.campaignId) && str(c.campaignName))
    .map((c): Reading => {
      const spend = money(num(c.spend));
      const orders = num(c.orders);
      const status = str(c.saStatusName || c.state).replace(/^CAMPAIGN_/, "").replace(/_DETAIL$/, "");
      return {
        kind: "ads-campaign",
        key: str(c.campaignId),
        data: {
          name: str(c.campaignName),
          status: status === "DELIVERING" ? "LIVE" : status,
          budget: num(c.campaignBudgetAmount),
          daily: str(c.campaignBudgetType) === "DAILY",
          start: indiaDate(Date.parse(str(c.startDate))),
          spend,
          revenue: money(num(c.sales)),
          orders,
          views: num(c.impressions),
          clicks: num(c.clicks),
          roi: money(num(c.roas)),
          cpo: orders ? money(spend / orders) : 0,
        },
      };
    });
}

/** Manage Products filters, as named in its address. */
const AMAZON_FILTERS: Record<string, string> = { Active: "live", Inactive: "paused", OutOfStock: "out_of_stock", SearchSuppressed: "blocked" };

function amazon(apiUrl: string, pageUrl: string, body: unknown): Reading[] {
  const path = apiUrl.split("?")[0]!;
  if (path.endsWith("/retrieveReport")) return amazonCampaigns(body);
  if (path.endsWith("/myinventory/gql")) {
    // The response doesn't say which filter it answers; the page's address does.
    const asked = new URL(pageUrl).searchParams;
    const found = obj(obj(obj(body).data).listingsV2);
    // Some accounts still get the older page, which ignores the filter (its address keeps
    // status=all): all it can give is the number of listings.
    if (asked.get("status") === "all") return count("total", found.count);
    const filter = asked.get("listingStatus") ?? "";
    const key = AMAZON_FILTERS[filter];
    if (!key || typeof found.count !== "number") return [];
    if (key !== "out_of_stock") return count(key, found.count);
    const listings = list(found.listings);
    // Not the filtered list (the page asked before applying the filter).
    if (listings.some((l) => obj(l.status).status !== "OUT_OF_STOCK")) return [];
    return [
      ...count(key, found.count),
      ...listings.flatMap((l): Reading[] => {
        const sku = str(obj(l.coreListingFields).sku);
        if (!sku) return [];
        const price = str(obj(obj(list(l.offers)[0]?.price).price).amount).replace(/,/g, "");
        return [{
          kind: "stock-out",
          key: sku,
          data: { sku, name: str(obj(l.listingData).title), size: "", image: str(l.imageUrl), price: num(price) || null, days: null },
        }];
      }),
    ];
  }

  const balance = path.match(/\/payments\/api\/balances\/(Total|AvailableNow)$/)?.[1];
  if (balance) {
    const rows = list(body);
    if (!rows.length) return [];
    const net = money(rows.reduce((a, r) => a + num(obj(r.amount).amount), 0));
    return [{ kind: "pay-total", key: balance === "Total" ? "balance" : "available", data: { net } }];
  }

  // The latest transfer to the bank of each payout type (online, and cash on delivery).
  if (path.endsWith("/payments/api/fund-transfer")) {
    return list(body).flatMap((t): Reading[] => {
      const date = indiaDate(obj(obj(obj(t.fundTransferDateMessage).substitutions).transferDate).dateEpochMillis);
      return date ? [{ kind: "pay-transfer", key: `${date}#${str(obj(t.accountGroup).accountType)}`, data: { net: money(num(obj(t.amount).amount)) } }] : [];
    });
  }

  if (/\/payments\/api\/groups\/?$/.test(path)) {
    const groups = list(obj(body).financialEventGroups);
    const starts = new Map<string, string>();
    // The page also asks for the open period alone: that is not a list of past payouts.
    if (groups.length > 1) {
      for (const g of groups) {
        const type = str(obj(g.accountGroup).accountType);
        const start = indiaDate(obj(g.financialEventGroupMetadata).groupStartTime);
        if (start && !(starts.get(type)! <= start)) starts.set(type, start);
      }
    }
    const reads = [...starts].map(([key, from]): Reading => ({ kind: "pay-read", key, data: { from } }));
    return groups.flatMap((g): Reading[] => {
      const meta = obj(g.financialEventGroupMetadata);
      const paid = meta.status === "Closed";
      // A closed period is paid when it closes; an open one only once a transfer date is set.
      const date = indiaDate(paid ? meta.groupEndTime : list(g.fundTransferInformations)[0]?.fundTransferInitiatedTime);
      if (!date) return [];
      const type = str(obj(g.accountGroup).accountType);
      return [{ kind: "pay-day", key: `${date}#${type}`, data: { state: paid ? "paid" : "upcoming", net: money(num(obj(g.totalAmount).amount)) } }];
    }).concat(reads);
  }
  return [];
}

const SITES: [string, Platform][] = [
  ["https://supplier.meesho.com/", "meesho"],
  ["https://seller.flipkart.com/", "flipkart"],
  ["https://sellercentral.amazon.in/", "amazon"],
  ["https://advertising.amazon.in/", "amazon"],
];

export function readFacts(apiUrl: string, pageUrl: string, body: unknown): Fact[] {
  const platform = SITES.find(([site]) => pageUrl.startsWith(site))?.[1];
  if (!platform) return [];
  const found = platform === "meesho" ? meesho(apiUrl, pageUrl, body) : platform === "flipkart" ? flipkart(apiUrl, body) : amazon(apiUrl, pageUrl, body);
  return found.map((f) => ({ platform, ...f }));
}

/**
 * Running totals are also kept under the day they were read, so the profit page can tell how much
 * was spent between two reads: Flipkart's service charges and each Amazon campaign's spend.
 */
function dated(facts: Fact[], at: string): Fact[] {
  const day = indiaToday(Date.parse(at));
  return facts.flatMap((f): Fact[] => {
    if (f.kind === "service-charges") return [{ ...f, key: day }];
    if (f.kind === "ads-campaign" && f.platform === "amazon" && num(f.data.spend) > 0) {
      return [f, { platform: f.platform, kind: "ad-spend", key: `${day}#${f.key}`, data: { spend: f.data.spend, start: f.data.start } }];
    }
    return [f];
  });
}

/** Saves figures as of `at`; an older response read again never replaces a newer one. */
export async function saveFacts(db: D1Database, firm: string, read: Fact[], at: string): Promise<void> {
  const facts = dated(read, at);
  const save = db.prepare(
    `INSERT INTO market_facts (firm, platform, kind, key, data, at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (firm, platform, kind, key) DO UPDATE SET data = excluded.data, at = excluded.at WHERE excluded.at >= market_facts.at`,
  );
  for (let i = 0; i < facts.length; i += 50) {
    await db.batch(facts.slice(i, i + 50).map((f) => save.bind(firm, f.platform, f.kind, f.key, JSON.stringify(f.data), at)));
  }
}

export interface FactRow {
  firm: string;
  platform: Platform;
  kind: Fact["kind"];
  key: string;
  data: string;
  at: string;
}

const SECTIONS = {
  stock: ["stock-count", "stock-out"],
  payments: ["pay-day", "pay-total", "pay-cards"],
  ads: ["ads-summary", "ads-campaign"],
} as const;
export type Section = keyof typeof SECTIONS;

/** List rows older than this, against the newest one, are no longer on the site's list. */
const SAME_READ_MS = 15 * 60_000;
const ORDER: Platform[] = ["meesho", "flipkart", "amazon"];

const latest = <T extends { at: string }>(rows: T[]): T[] => {
  const newest = rows.reduce((a, r) => Math.max(a, Date.parse(r.at)), 0);
  return rows.filter((r) => newest - Date.parse(r.at) <= SAME_READ_MS);
};

/** Flipkart and Amazon have no overall ad totals that are read, so their campaigns are added up. */
function addUp(campaigns: Obj[]) {
  if (!campaigns.length) return null;
  const sum = (k: string) => money(campaigns.reduce((a, c) => a + num(c[k]), 0));
  const spend = sum("spend");
  const revenue = sum("revenue");
  return { spend, revenue, orders: sum("orders"), clicks: sum("clicks"), views: sum("views"), roi: spend ? money(revenue / spend) : 0 };
}

/**
 * Payment days, oldest first. Amazon's payout types are added up by date. Flipkart and Amazon send
 * nothing for a payout below zero (the next one is smaller instead), so a paid one is zero there.
 */
function payoutDays(platform: Platform, rows: { key: string; data: Obj; at: string }[]) {
  const days = new Map<string, Obj & { date: string; at: string }>();
  for (const r of rows) {
    const date = r.key.slice(0, 10);
    if (platform === "meesho") {
      days.set(r.key, { date, ...r.data, at: r.at });
      continue;
    }
    const net = r.data.state === "paid" ? Math.max(0, num(r.data.net)) : num(r.data.net);
    const key = `${date}|${str(r.data.state)}`;
    const same = days.get(key);
    days.set(key, { date, ...r.data, net: money(num(same?.net) + net), at: same && same.at > r.at ? same.at : r.at });
  }
  return [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/** One card for each firm on each marketplace, with its figures and when they were last read. */
export function groupFacts(rows: FactRow[]) {
  const cards = [...new Map(rows.map((r) => [`${r.firm}\n${r.platform}`, r])).values()].sort(
    (a, b) => a.firm.localeCompare(b.firm) || ORDER.indexOf(a.platform) - ORDER.indexOf(b.platform),
  );
  return cards.map(({ firm, platform }) => {
    const mine = rows.filter((r) => r.firm === firm && r.platform === platform).map((r) => ({ ...r, data: JSON.parse(r.data) as Obj }));
    const of = (kind: Fact["kind"]) => mine.filter((r) => r.kind === kind);
    const one = (kind: Fact["kind"], key = "") => of(kind).find((r) => r.key === key)?.data ?? null;
    const counts = Object.fromEntries(of("stock-count").map((r) => [r.key, num(r.data.value)]));
    const campaigns = latest(of("ads-campaign")).map((r) => r.data);
    return {
      firm,
      platform,
      at: mine.reduce((a, r) => (r.at > a ? r.at : a), ""),
      counts,
      outOfStock: counts.out_of_stock === 0 ? [] : latest(of("stock-out")).map((r) => r.data),
      days: payoutDays(platform, of("pay-day")),
      totals: Object.fromEntries(of("pay-total").map((r) => [r.key, num(r.data.net)])),
      cards: one("pay-cards"),
      summary: one("ads-summary") ?? (platform === "meesho" ? null : addUp(campaigns)),
      campaigns,
    };
  });
}

export type GroupedCard = ReturnType<typeof groupFacts>[number];

/** One firm's figure on one marketplace: read, not set up (no account), or set up but not read yet. */
export type Cell = { state: "read"; coming: number; received: number } | { state: "none" } | { state: "unread" };

export interface Consolidated {
  today: string;
  /** First day of the received window (`today` and the 29 days before it). */
  from: string;
  /** Net of every payment day from today on, deductions included. */
  coming: number;
  /** The part of `coming` with no payment date yet (Flipkart's outstanding beyond its dated days). */
  undated: number;
  /** The deducted part of `coming`: payment days that are negative, summed (zero or below). */
  takenFromYou: number;
  deductionDays: number;
  received: number;
  comingDays: number;
  readCells: number;
  notRead: number;
  /** Oldest read among the cells that were read; null if none. */
  oldestRead: string | null;
  /** Oldest read among this firm's read cells; null if none was read. */
  firms: { firm: string; paused: boolean; lastRead: string | null; cells: Record<Platform, Cell> }[];
  totals: Record<Platform, { coming: number; received: number }>;
  /** Bars for the chart: the 7 days before today (paid) and the 7 from today (coming), by marketplace. */
  daily: { date: string; platform: Platform; state: "paid" | "upcoming"; net: number }[];
}

const RECEIVED_DAYS = 30;
const CHART_DAYS = 7;
const shift = (iso: string, days: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
/** A firm is expected to have a marketplace when its account for it is named (Meesho: its store id). */
const hasAccount = (f: Firm, p: Platform) => (p === "meesho" ? !!f.storeId : p === "flipkart" ? !!f.flipkartAccount : !!f.amazonAccount);
export const indiaToday = (now = Date.now()) => new Date(now + 19_800_000).toISOString().slice(0, 10);

/**
 * A card's payment days as paid or coming. A coming day whose date has passed, still on the newest
 * coming list read, has been paid but not read as paid yet: it counts as paid. One left off a newer
 * list (Meesho folds a negative day into a later one) counts nowhere. Flipkart and Amazon send
 * nothing when a payout is below zero, and take it from the next one, so it counts as zero.
 */
export function paymentDays(card: GroupedCard, today: string): { date: string; state: string; net: number; at: string }[] {
  const listed = (card.days as Obj[]).map((d) => ({ date: str(d.date), state: str(d.state), net: num(d.net), at: str(d.at) }));
  const newestComing = listed.filter((d) => d.state === "upcoming").reduce((a, d) => Math.max(a, Date.parse(d.at) || 0), 0);
  const carried = card.platform !== "meesho";
  return listed.flatMap((d) => {
    if (carried && d.net < 0 && d.date < today) return [{ ...d, state: "paid", net: 0 }];
    if (d.state !== "upcoming" || d.date >= today) return [d];
    return newestComing - (Date.parse(d.at) || 0) <= SAME_READ_MS ? [{ ...d, state: "paid" }] : [];
  });
}

/**
 * The payments of every configured firm on every marketplace, added up. Only the
 * figures that were read are added; a missing one is never counted as zero.
 * Paused firms are left out unless `includePaused`.
 */
export function consolidate(cards: GroupedCard[], firms: Firm[], today: string, includePaused: boolean): Consolidated {
  const from = shift(today, 1 - RECEIVED_DAYS);
  const chartFrom = shift(today, -CHART_DAYS);
  const chartTo = shift(today, CHART_DAYS);
  const byKey = new Map(cards.map((c) => [`${c.firm}\n${c.platform}`, c]));
  const totals = Object.fromEntries(ORDER.map((p) => [p, { coming: 0, received: 0 }])) as Consolidated["totals"];
  const daily = new Map<string, Consolidated["daily"][number]>();
  const comingDates = new Set<string>();
  const out = { coming: 0, undated: 0, takenFromYou: 0, deductionDays: 0, received: 0, readCells: 0, notRead: 0, oldestRead: null as string | null };

  const shown = firms.filter((f) => includePaused || f.active).sort((a, b) => a.name.localeCompare(b.name));
  const rows = shown.map((f) => {
    let lastRead: string | null = null;
    const cells = Object.fromEntries(ORDER.map((p): [Platform, Cell] => {
      const card = byKey.get(`${f.name}\n${p}`);
      if (!card) {
        if (!hasAccount(f, p)) return [p, { state: "none" }];
        out.notRead++;
        return [p, { state: "unread" }];
      }
      const days = paymentDays(card, today);
      const upcoming = days.filter((d) => d.state === "upcoming" && d.date >= today);
      const paid = days.filter((d) => d.state === "paid" && d.date >= from && d.date <= today);
      // Flipkart's outstanding total also holds an amount with no payment date yet ("remaining"),
      // so its own total, not the dated days alone, is what is coming.
      const outstanding = p === "flipkart" ? card.totals.outstanding : undefined;
      const coming = typeof outstanding === "number" ? money(outstanding) : sumOf(upcoming), received = sumOf(paid);
      if (typeof outstanding === "number") out.undated = money(out.undated + outstanding - sumOf(upcoming));
      out.readCells++;
      out.oldestRead = out.oldestRead === null || card.at < out.oldestRead ? card.at : out.oldestRead;
      lastRead = lastRead === null || card.at < lastRead ? card.at : lastRead;
      out.coming += coming;
      out.received += received;
      totals[p].coming += coming;
      totals[p].received += received;
      for (const d of upcoming) {
        comingDates.add(d.date);
        if (d.net < 0) {
          out.takenFromYou += d.net;
          out.deductionDays++;
        }
      }
      for (const d of days) {
        const inChart = (d.state === "paid" && d.date >= chartFrom && d.date < today) || (d.state === "upcoming" && d.date >= today && d.date < chartTo);
        if (!inChart) continue;
        const key = `${d.date}|${p}|${d.state}`;
        const bar = daily.get(key) ?? { date: d.date, platform: p, state: d.state as "paid" | "upcoming", net: 0 };
        bar.net = money(bar.net + d.net);
        daily.set(key, bar);
      }
      return [p, { state: "read", coming, received }];
    })) as Record<Platform, Cell>;
    return { firm: f.name, paused: !f.active, lastRead, cells };
  });

  for (const t of Object.values(totals)) {
    t.coming = money(t.coming);
    t.received = money(t.received);
  }
  return {
    today,
    from,
    coming: money(out.coming),
    undated: money(out.undated),
    takenFromYou: money(out.takenFromYou),
    deductionDays: out.deductionDays,
    received: money(out.received),
    comingDays: comingDates.size,
    readCells: out.readCells,
    notRead: out.notRead,
    oldestRead: out.oldestRead,
    firms: rows,
    totals,
    daily: [...daily.values()].sort((a, b) => a.date.localeCompare(b.date) || ORDER.indexOf(a.platform) - ORDER.indexOf(b.platform)),
  };
}

const sumOf = (days: { net: number }[]) => money(days.reduce((a, d) => a + d.net, 0));

export async function marketSection(db: D1Database, section: Section, options: { includePaused?: boolean; today?: string } = {}) {
  const kinds = SECTIONS[section];
  const { results } = await db
    .prepare(`SELECT * FROM market_facts WHERE kind IN (${kinds.map(() => "?").join(",")})`)
    .bind(...kinds)
    .all<FactRow>();
  const cards = groupFacts(results);
  if (section !== "payments") return { cards };
  const firms = await listFirms(db);
  return { cards, consolidated: consolidate(cards, firms, options.today ?? indiaToday(), options.includePaused ?? false) };
}
