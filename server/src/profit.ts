import { getProfitRates, listFirms, type ProfitRates } from "./config.js";
import { formatSheetDate } from "./dates.js";
import { UserError } from "./errors.js";
import { expensesReport, listExpenses } from "./expenses.js";
import { orderFees } from "./fees.js";
import { consolidate, groupFacts, indiaToday, paymentDays, type FactRow, type Platform } from "./market-facts.js";
import { periodStart, type Period } from "./reports.js";
import { SITES } from "./sites.js";
import { MASTER_OF_ORDER, masterCost, readMaster } from "./sku-master.js";
import { dayNumber, VALUE } from "./today.js";

/**
 * Profit and loss for a range of order dates. An order counts on the day it was
 * placed (India time), money settled on the day it was paid.
 *
 *   profit = sales of orders shipped and not returned
 *          - what those goods cost - marketplace fees - return courier charges
 *          - ads - packing on every order placed, cancelled ones included
 *          + claims paid - goods lost in claims paid or rejected
 *
 * Rent, salaries and other costs outside orders (expenses.ts) are sent beside it,
 * for the page to take off the profit of whole firms.
 *
 * Returned goods are taken as fit to sell again, unless a claim was raised for
 * them. Many claims carry no order date, so a claim counts on the day it was
 * paid or decided, or raised if neither is known. Fees are worked
 * out per order from each site's slabs, or from what Meesho pays for the order once that is read (fees.ts). Days are day numbers (see dayNumber).
 */

const DAY = 86_400_000;
const MAX_DAYS = 366;
/** The app began reading orders on this day; ones placed before it are incomplete. */
export const ORDERS_SINCE = "02-Dec-2026";
/** Orders this old have mostly had their returns, so they show how many come back. */
const SETTLED_AGE = { from: 14, to: 27 };
/** Ads are billed with GST on top of the spend Amazon shows. */
export const GST = 1.18;
/** A total first read with no dates is taken as this many days' worth, up to that read. */
const FIRST_READ_DAYS = 30;
/** Used only when no order has a saved cost to take an average from. */
const COST_SHARE = 0.57;

const isoDay = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / DAY;
const toIso = (n: number) => new Date(n * DAY).toISOString().slice(0, 10);
const round = (n: number) => Math.round(n * 100) / 100 || 0;

/* ---------------- ads by day ---------------- */

export type ByDay = Map<number, number>;

/** Shares an amount equally over the days from..to. */
function spread(out: ByDay, amount: number, from: number, to: number) {
  const first = Math.min(from, to);
  for (let d = first; d <= to; d++) out.set(d, (out.get(d) ?? 0) + amount / (to - first + 1));
}

/**
 * Meesho takes ads out of its payouts two days later: a payout on day D covers
 * ads up to D-2. While a payout is negative it is not sent, and the next one
 * repeats its ads, so only the increase is new.
 */
export function meeshoAds(payDays: { date: string; state: string; net: number; ads: number }[]): { byDay: ByDay; readTo: number | null } {
  const byDay: ByDay = new Map();
  let covered: number | null = null;
  let carried = 0;
  // A coming payout with no ads yet says nothing about its days.
  const days = payDays.filter((d) => d.state === "paid" || d.ads > 0).sort((a, b) => a.date.localeCompare(b.date));
  for (const d of days) {
    const to = isoDay(d.date) - 2;
    const spent = d.ads >= carried ? d.ads - carried : d.ads;
    if (spent > 0) spread(byDay, spent, covered === null ? to : covered + 1, to);
    covered = Math.max(covered ?? to, to);
    carried = d.state === "upcoming" && d.net < 0 ? d.ads : 0;
  }
  return { byDay, readTo: covered };
}

/**
 * Flipkart's service charges (most likely ads) as the running total still to be
 * taken. The total drops when a payout that was on its way (`due`) has gone.
 */
export function flipkartCharges(reads: FlipkartRead[]): ByDay {
  const byDay = flipkartNewCharges(reads);
  const first = [...reads].sort((a, b) => a.day - b.day)[0];
  if (first) spread(byDay, first.total, first.day - FIRST_READ_DAYS + 1, first.day);
  return byDay;
}

export interface FlipkartRead { day: number; total: number; due: Record<string, number> }

/** Only the charges added after the first read. */
export function flipkartNewCharges(reads: FlipkartRead[]): ByDay {
  const byDay: ByDay = new Map();
  const sorted = [...reads].sort((a, b) => a.day - b.day);
  sorted.forEach((read, i) => {
    const before = sorted[i - 1];
    if (!before) return;
    const gone = Object.entries(before.due).reduce((n, [date, amount]) => n + (isoDay(date) < read.day && !(date in read.due) ? amount : 0), 0);
    const spent = read.total - (before.total - gone);
    if (spent > 0.005) spread(byDay, spent, before.day + 1, read.day);
  });
  return byDay;
}

/**
 * Amazon campaigns, each with the spend it had reached on the days it was read.
 * What a campaign had spent by its first read is shared over the days since it
 * began. If that is longer than a month, those days can't be told: `undated`.
 */
export function amazonAds(reads: { campaign: string; day: number; spend: number; start: string }[]): { byDay: ByDay; undated: number } {
  const byDay: ByDay = new Map();
  let undated = 0;
  const last = new Map<string, { day: number; spend: number }>();
  for (const r of [...reads].sort((a, b) => a.day - b.day)) {
    const before = last.get(r.campaign);
    if (before) {
      if (r.spend > before.spend) spread(byDay, (r.spend - before.spend) * GST, before.day + 1, r.day);
    } else {
      const start = r.start ? isoDay(r.start) : NaN;
      if (start <= r.day && r.day - start <= FIRST_READ_DAYS) spread(byDay, r.spend * GST, start, r.day);
      else undated += r.spend * GST;
    }
    last.set(r.campaign, { day: r.day, spend: r.spend });
  }
  return { byDay, undated };
}

/* ---------------- totals ---------------- */

/** Orders alike in day, firm, platform, SKU, price, quantity and status. */
export interface OrderRow {
  date: string | null;
  firm: string;
  platform: string;
  sku: string | null;
  title: string | null;
  master: string | null;
  status: string | null;
  qty: number | null;
  /** Sale value of one order; null when it has no price. */
  value: number | null;
  orders: number;
  rto: number;
  customer: number;
  /** Orders with no return charge read. */
  uncharged?: number;
  /** What Meesho pays for one of these orders; null when not read yet. */
  paid?: number | null;
}

/** A claim on a returned order. */
export interface ClaimRow {
  firm: string;
  platform: string;
  master: string | null;
  /** The order's own status. */
  order: string | null;
  /** Approved, Rejected or Open. */
  status: string;
  raised: string | null;
  /** Meesho's latest message; for a paid claim it gives the amount and the day. */
  reply: string | null;
  /** The amount approved and the day it was decided, on sites that give them as figures. */
  amount?: number | null;
  decided?: string | null;
  qty: number | null;
  value: number | null;
}

/** "Your claim payment of Rs 821.53 for this order was done on 23 Nov 2026 with ..." */
export function claimPayment(reply: string | null): { amount: number; day: number } | null {
  const m = reply?.match(/claim payment of Rs\.?\s*([\d,]+(?:\.\d+)?).*?done on (\d{1,2}) ([A-Za-z]{3})[a-z]* (\d{4})/i);
  const day = m ? dayNumber(`${m[2]!.padStart(2, "0")}-${m[3]}-${m[4]}`) : null;
  return m && day !== null ? { amount: Number(m[1]!.replace(/,/g, "")), day } : null;
}

const ZERO = {
  orders: 0, cancelled: 0, waiting: 0, kept: 0, returned: 0, sales: 0, savedCost: 0, estimatedCost: 0, noCost: 0,
  rto: 0, customer: 0, uncharged: 0, fees: 0, lower: 0,
  // Of the Meesho orders whose payment was read: how many, their fees with the lower prices, and those alone.
  paidOrders: 0, paidFees: 0, paidLower: 0, ads: 0, packing: 0, badPrice: 0,
  claimsApproved: 0, claimsRejected: 0, claimsOpen: 0, claimPaid: 0, claimLost: 0, claimOpenCost: 0, profit: 0,
};
export type Totals = typeof ZERO;

function add(to: Totals, from: Totals) {
  for (const k of Object.keys(ZERO) as (keyof Totals)[]) to[k] += from[k];
}

function finish(t: Totals): Totals {
  const out = { ...t };
  for (const k of Object.keys(ZERO) as (keyof Totals)[]) out[k] = round(t[k]);
  out.profit = round(t.sales - t.savedCost - t.estimatedCost - t.fees - t.rto - t.customer - t.ads - t.packing + t.claimPaid - t.claimLost);
  return out;
}

const stageOf = (status: string | null): "cancelled" | "returned" | "kept" | "waiting" =>
  status === "Cancelled" ? "cancelled" : /^(Return|Claim)/.test(status ?? "") ? "returned" : /^(Shipped|Delivered)/.test(status ?? "") ? "kept" : "waiting";

/** A saree, shirt and vesti set under a master SKU that isn't a combo: its cost is likely too low. */
const looksCombo = (title: string | null) => /saree/i.test(title ?? "") && /shirt/i.test(title ?? "");
const namedCombo = (name: string) => /(^|[^a-z])(vs|com|combo)([^a-z]|$)/i.test(name);

export interface ProfitInput {
  from: number;
  to: number;
  today: number;
  rows: OrderRow[];
  claims?: ClaimRow[];
  /** Cost of one piece and the product name, by master SKU. */
  masters: Map<string, { name: string; combo: boolean; cost: number | null }>;
  /** Ads by firm and platform ("firm\nMeesho"), then by day. */
  ads: Map<string, ByDay>;
  rates: ProfitRates;
}

export function buildProfit({ from, to, today, rows, claims = [], masters, ads, rates }: ProfitInput) {
  const costOf = (r: OrderRow) => (r.master ? masters.get(r.master.toUpperCase())?.cost ?? null : null);
  const dated = rows.flatMap((r) => {
    const day = dayNumber(r.date);
    return day === null ? [] : [{ ...r, day, stage: stageOf(r.status) }];
  });

  // An order with no saved cost takes its firm's average cost as a share of the price.
  const average = new Map<string, { cost: number; sales: number }>();
  for (const r of dated) {
    const cost = costOf(r);
    if (r.stage !== "kept" || cost === null || !r.value) continue;
    const a = average.get(r.firm) ?? { cost: 0, sales: 0 };
    a.cost += cost * (r.qty ?? 1) * r.orders;
    a.sales += r.value * r.orders;
    average.set(r.firm, a);
  }
  const shareOf = (firm: string) => { const a = average.get(firm); return a?.sales ? a.cost / a.sales : COST_SHARE; };

  const totalsOf = (r: (typeof dated)[number]): Totals => {
    const t = { ...ZERO, orders: r.orders, rto: r.rto, customer: r.customer, packing: r.orders * rates.packing };
    t[r.stage] = r.orders;
    // Meesho gives a charge with every return it charges for.
    if (r.stage === "returned" && r.platform !== "Meesho") t.uncharged = r.uncharged ?? 0;
    if (r.stage !== "kept") return t;
    const cost = costOf(r), pieces = r.qty ?? 1;
    t.sales = (r.value ?? 0) * r.orders;
    const fee = orderFees(r, rates);
    t.fees = fee.fees * r.orders;
    t.lower = fee.lower * r.orders;
    if (r.platform === "Meesho" && r.paid) {
      t.paidOrders = r.orders;
      t.paidFees = t.fees;
      t.paidLower = t.lower;
    }
    if (cost === null) {
      t.noCost = r.orders;
      t.estimatedCost = t.sales * shareOf(r.firm);
    } else {
      t.savedCost = cost * pieces * r.orders;
    }
    // No price, or sold below what the goods cost.
    if (!r.value || (cost !== null && r.value < cost * pieces)) t.badPrice = r.orders;
    return t;
  };

  const cells = new Map<string, Totals>();
  const days = new Map<number, Totals>();
  const skus = new Map<string, Totals>();
  const combos = new Map<string, { firm: string; platform: string; sku: string; master: string; orders: number }>();
  const soldLess = new Map<string, { firm: string; sku: string; read: number; orders: number; less: number }>();
  const into = <K>(map: Map<K, Totals>, key: K, t: Totals) => { const have = map.get(key) ?? { ...ZERO }; add(have, t); map.set(key, have); };

  for (let d = from; d <= to; d++) days.set(d, { ...ZERO });
  const inRange = dated.filter((r) => r.day >= from && r.day <= to);
  for (const r of inRange) {
    const t = totalsOf(r);
    into(cells, `${r.firm}\n${r.platform}`, t);
    into(days, r.day, t);
    into(skus, r.master?.toUpperCase() ?? "", t);
    if (t.paidOrders && r.value) {
      const key = `${r.firm}\n${r.sku ?? ""}`;
      const s = soldLess.get(key) ?? { firm: r.firm, sku: r.sku ?? "", read: 0, orders: 0, less: 0 };
      s.read += t.paidOrders;
      if (t.paidLower > 0) { s.orders += t.paidOrders; s.less += t.paidLower; }
      soldLess.set(key, s);
    }
    const m = r.master ? masters.get(r.master.toUpperCase()) : null;
    if (r.master && r.sku && m && r.stage === "kept" && looksCombo(r.title) && !m.combo && !namedCombo(r.master) && !namedCombo(m.name)) {
      const key = [r.firm, r.platform, r.sku].join("\n");
      const c = combos.get(key) ?? { firm: r.firm, platform: r.platform, sku: r.sku, master: r.master, orders: 0 };
      c.orders += r.orders;
      combos.set(key, c);
    }
  }
  for (const c of claims) {
    const paid = c.status === "Approved" ? claimPayment(c.reply) ?? (c.amount ? { amount: c.amount, day: dayNumber(c.decided ?? null) } : null) : null;
    const day = paid?.day ?? dayNumber(c.decided ?? null) ?? dayNumber(c.raised);
    if (day === null || day < from || day > to) continue;
    const code = c.master?.toUpperCase() ?? "";
    const cost = masters.get(code)?.cost ?? null;
    // The goods of a kept order are already counted in its cost.
    const goods = stageOf(c.order) === "kept" ? 0 : cost === null ? (c.value ?? 0) * shareOf(c.firm) : cost * (c.qty ?? 1);
    const t = { ...ZERO };
    if (c.status === "Open") {
      t.claimsOpen = 1;
      t.claimOpenCost = goods;
    } else {
      t[c.status === "Approved" ? "claimsApproved" : "claimsRejected"] = 1;
      t.claimPaid = paid?.amount ?? 0;
      t.claimLost = goods;
    }
    into(cells, `${c.firm}\n${c.platform}`, t);
    into(days, day, t);
    into(skus, code, t);
  }
  for (const [key, byDay] of ads) {
    for (const [day, amount] of byDay) {
      if (day < from || day > to) continue;
      into(cells, key, { ...ZERO, ads: amount });
      into(days, day, { ...ZERO, ads: amount });
    }
  }
  // Ad spend isn't known per product: each firm's ads on a site are shared equally over its shipped orders there.
  for (const r of inRange) {
    if (r.stage !== "kept" && r.stage !== "returned") continue;
    const cell = cells.get(`${r.firm}\n${r.platform}`)!;
    into(skus, r.master?.toUpperCase() ?? "", { ...ZERO, ads: (cell.ads * r.orders) / (cell.kept + cell.returned) });
  }

  const all = { ...ZERO };
  for (const t of cells.values()) add(all, t);
  const total = finish(all);

  // Orders under two weeks old are still being returned. What is left if they come back as often as the two weeks before.
  const since = dayNumber(ORDERS_SINCE)!;
  const sumDays = (first: number, last: number) => {
    const t = { ...ZERO };
    for (const r of dated) if (r.day >= first && r.day <= last) add(t, totalsOf(r));
    return t;
  };
  const olderFrom = Math.max(today - SETTLED_AGE.to, since + 1), olderTo = today - SETTLED_AGE.from;
  const older = sumDays(olderFrom, olderTo);
  const young = sumDays(Math.max(from, today - SETTLED_AGE.from + 1), to);
  const olderShipped = older.kept + older.returned, youngShipped = young.kept + young.returned;
  let later: { profit: number; rate: number; from: string; to: string } | null = null;
  if (olderShipped >= 10 && young.kept) {
    const rate = older.returned / olderShipped;
    const more = Math.min(young.kept, rate * youngShipped - young.returned);
    if (more >= 1) {
      const each = (young.sales - young.savedCost - young.estimatedCost - young.fees) / young.kept;
      const charge = older.returned ? (older.rto + older.customer) / older.returned : 0;
      later = { profit: round(total.profit - more * (each + charge)), rate: round(rate * 100), from: toIso(olderFrom), to: toIso(olderTo) };
    }
  }

  // Bars: a day each, or weeks and months for a long range.
  const step: Period = to - from < 62 ? "day" : to - from < 200 ? "week" : "month";
  const bars = new Map<number, Totals>();
  for (const [day, t] of days) into(bars, Math.max(from, periodStart(day, step)), t);

  const estimates = [...cells].reduce((n, [key, t]) => n + t.fees - t.paidFees + t.estimatedCost + (key.endsWith("\nMeesho") ? 0 : t.ads), 0);
  return {
    total,
    later,
    estimates: round(estimates),
    cells: [...cells].map(([key, t]) => ({ firm: key.split("\n")[0]!, platform: key.split("\n")[1]!, ...finish(t) })),
    step,
    bars: [...bars].sort((a, b) => a[0] - b[0]).map(([day, t]) => ({ date: toIso(day), recent: day > today - SETTLED_AGE.from, ...finish(t) })),
    skus: [...skus].map(([code, t]) => ({ code, name: masters.get(code)?.name ?? "", ...finish(t) })).sort((a, b) => b.profit - a.profit),
    /** Meesho listings with orders paid at less than the saved price. */
    soldLess: [...soldLess.values()].filter((s) => s.orders).map((s) => ({ ...s, less: round(s.less) })).sort((a, b) => b.less - a.less),
    combos: [...combos.values()].sort((a, b) => b.orders - a.orders),
  };
}

/* ---------------- reading ---------------- */

const NAMES = Object.fromEntries(SITES.map((s) => [s.platform.toLowerCase(), s.platform])) as Record<Platform, string>;

/** Ads per firm and platform from the saved figures, how far Meesho's go, and Amazon spend with no dates. */
export function adsFromFacts(facts: FactRow[]) {
  const rows = facts.map((f) => ({ ...f, data: JSON.parse(f.data) as Record<string, unknown> }));
  const ads = new Map<string, ByDay>();
  let meeshoTo: number | null = null, amazonUndated = 0;
  for (const firm of new Set(rows.map((r) => r.firm))) {
    const of = (platform: Platform, kind: string) => rows.filter((r) => r.firm === firm && r.platform === platform && r.kind === kind);
    const payDays = of("meesho", "pay-day").map((r) => ({ date: r.key, state: String(r.data.state), net: Number(r.data.net) || 0, ads: Number(r.data.ads) || 0 }));
    if (payDays.length) {
      const { byDay, readTo } = meeshoAds(payDays);
      ads.set(`${firm}\nMeesho`, byDay);
      if (readTo !== null) meeshoTo = Math.min(meeshoTo ?? readTo, readTo);
    }
    ads.set(`${firm}\nFlipkart`, flipkartCharges(of("flipkart", "service-charges").map((r) => ({
      day: isoDay(r.key), total: Number(r.data.total) || 0, due: (r.data.due ?? {}) as Record<string, number>,
    }))));
    const amazon = amazonAds(of("amazon", "ad-spend").map((r) => ({
      campaign: r.key.slice(11), day: isoDay(r.key.slice(0, 10)), spend: Number(r.data.spend) || 0, start: String(r.data.start ?? ""),
    })));
    ads.set(`${firm}\nAmazon`, amazon.byDay);
    amazonUndated += amazon.undated;
  }
  return { ads, meeshoTo, amazonUndated };
}

/**
 * Money that reached the bank in the range. A payout below zero is never sent
 * (the site takes it from a later one), so only positive ones count. Amazon pays
 * online and cash on delivery orders apart; its transfers fill in the kind its
 * payout list leaves out.
 */
export function settledFrom(facts: FactRow[], from: string, to: string, today: string) {
  return groupFacts(facts).map((card) => {
    const paid = new Map<string, number>();
    const rows = facts.filter((f) => f.firm === card.firm && f.platform === card.platform);
    if (card.platform === "amazon") {
      for (const f of rows) {
        const data = JSON.parse(f.data) as { state?: string; net?: number };
        if (f.kind === "pay-transfer" || (f.kind === "pay-day" && data.state === "paid" && !paid.has(f.key))) paid.set(f.key, Number(data.net) || 0);
      }
    } else {
      for (const d of paymentDays(card, today)) if (d.state === "paid") paid.set(d.date, d.net);
    }
    let amount = 0;
    for (const [key, net] of paid) {
      const date = key.slice(0, 10);
      if (net > 0 && date >= from && date <= to && date <= today) amount += net;
    }
    // Whether the site's own payout lists cover the dates: Amazon has one for each of its two payout types.
    const reads = rows.filter((f) => f.kind === "pay-read" && (JSON.parse(f.data) as { from: string }).from <= from).length;
    const complete = card.platform === "meesho" || reads >= (card.platform === "amazon" ? 2 : 1);
    return { firm: card.firm, platform: NAMES[card.platform], amount: round(amount), complete };
  });
}

export async function profitReport(db: D1Database, query: URLSearchParams, now = Date.now()) {
  const today = indiaToday(now);
  const date = (name: string, fallback: string) => {
    const v = query.get(name) || fallback;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v)) || toIso(isoDay(v)) !== v) throw new UserError("Pick a valid date.");
    return v;
  };
  let to = date("to", today);
  if (to > today) to = today;
  const from = date("from", toIso(isoDay(to) - 29));
  if (from > to) throw new UserError("The first date must not be after the last one.");
  const first = isoDay(from), last = isoDay(to), now0 = isoDay(today);
  if (last - first >= MAX_DAYS) throw new UserError("Pick at most one year.");
  const firm = query.get("firm") || null;
  const platform = query.get("platform") || null;

  // The chosen days, and the older ones that show how many orders come back.
  const wanted = new Set<number>();
  for (let d = first; d <= last; d++) wanted.add(d);
  for (let d = now0 - SETTLED_AGE.to; d <= now0 - SETTLED_AGE.from; d++) wanted.add(d);
  const dates = JSON.stringify([...wanted].map((d) => formatSheetDate(d * DAY)));

  const [{ results: rows }, { results: claims }, undated, { results: allFacts }, { products, masters }, firms, rates, expenses] = await Promise.all([
    db.prepare(
      `SELECT order_date AS date, firm, platform, TRIM(sku) AS sku, MAX(product) AS title, ${MASTER_OF_ORDER} AS master, status, qty, ${VALUE} AS value,
         COUNT(*) AS orders, SUM(COALESCE(courier_return_charge, 0)) AS rto, SUM(COALESCE(customer_return_charge, 0)) AS customer,
         SUM(courier_return_charge IS NULL AND customer_return_charge IS NULL) AS uncharged, p.amount AS paid
       FROM orders LEFT JOIN order_payments p USING (firm, sub_order_id)
       WHERE order_date IN (SELECT value FROM json_each(?1)) AND (?2 IS NULL OR firm = ?2) AND (?3 IS NULL OR platform = ?3)
       GROUP BY order_date, firm, platform, TRIM(sku), status, qty, price, p.amount`,
    ).bind(dates, firm, platform).all<OrderRow>(),
    db.prepare(
      `SELECT firm, platform, ${MASTER_OF_ORDER} AS master, orders.status AS "order", c.status AS status, claim_date AS raised, c.reply AS reply, c.amount AS amount, c.decided AS decided, qty, ${VALUE} AS value
       FROM orders JOIN order_claims c USING (firm, sub_order_id)
       WHERE (?1 IS NULL OR firm = ?1) AND (?2 IS NULL OR platform = ?2)`,
    ).bind(firm, platform).all<ClaimRow>(),
    db.prepare(
      `SELECT COUNT(*) AS n FROM orders WHERE order_date IS NULL AND (?1 IS NULL OR firm = ?1) AND (?2 IS NULL OR platform = ?2)`,
    ).bind(firm, platform).first<{ n: number }>(),
    db.prepare("SELECT * FROM market_facts WHERE kind IN ('pay-day', 'pay-total', 'pay-transfer', 'pay-read', 'service-charges', 'ad-spend')").all<FactRow>(),
    readMaster(db),
    listFirms(db),
    getProfitRates(db),
    listExpenses(db),
  ]);

  const facts = allFacts.filter((f) => (!firm || f.firm === firm) && (!platform || NAMES[f.platform] === platform));
  const { ads, meeshoTo, amazonUndated } = adsFromFacts(facts);
  const names = new Map(products.map((p) => [p.id, p.name]));
  const info = new Map(masters.map((m) => [m.code.toUpperCase(), {
    name: names.get(m.productId) ?? m.code, combo: m.type === "combo", cost: masterCost(masters, products, m.code),
  }]));
  const report = buildProfit({ from: first, to: last, today: now0, rows, claims, masters: info, ads, rates });

  const settled = settledFrom(facts, from, to, today);
  const coming = consolidate(groupFacts(facts), firms, today, true).firms.flatMap((f) =>
    (Object.keys(NAMES) as Platform[]).flatMap((p) => { const c = f.cells[p]; return c.state === "read" ? [{ firm: f.firm, platform: NAMES[p], amount: c.coming }] : []; }));

  return {
    from, to, today,
    early: first < dayNumber(ORDERS_SINCE)! ? toIso(dayNumber(ORDERS_SINCE)!) : null,
    firms: firms.map((f) => f.name),
    activeFirms: firms.filter((f) => f.active).map((f) => f.name),
    platforms: SITES.map((s) => s.platform),
    rates,
    ...report,
    expenses: expensesReport(expenses, firms, first, last, firm),
    settled,
    coming,
    /** Last day whose Meesho ads have been read; later days show none yet. */
    meeshoAdsTo: meeshoTo === null ? null : toIso(meeshoTo),
    amazonUndatedAds: round(amazonUndated),
    undatedOrders: undated?.n ?? 0,
  };
}
