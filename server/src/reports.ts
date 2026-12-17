import { listFirms } from "./config.js";
import { formatSheetDate } from "./dates.js";
import { SITES } from "./sites.js";
import { MASTER_OF_ORDER } from "./sku-master.js";
import { dayNumber, VALUE } from "./today.js";

/**
 * Orders over time for the Reports tab. An order (one sub-order) counts on the
 * day it was placed, India time; weeks run Monday to Sunday. Cancelled orders
 * count on the day they were placed, returns on the day they came back. Net
 * orders are the orders less the cancelled ones; returns are shown apart and
 * not taken off. Values leave out cancelled orders.
 */

export type Period = "day" | "week" | "month";

export const RECEIVED = "(SELECT rc.date FROM order_received rc WHERE rc.firm = orders.firm AND rc.sub_order_id = orders.sub_order_id)";
const RAISED = "(SELECT r.date FROM order_returns r WHERE r.firm = orders.firm AND r.sub_order_id = orders.sub_order_id)";
/** The day a return came back: the site's own date; for an older return without one, the day it was raised. */
export const CAME_BACK = `COALESCE(${RECEIVED}, ${RAISED}, order_date)`;
/** Returns that reached the seller. One still on its way counts once it arrives. */
export const CAME_BACK_ONLY = `(status = 'Returned' OR ${RECEIVED} IS NOT NULL)`;
const SHOWN: Record<Period, number> = { day: 30, week: 12, month: 12 };

/** Orders of one day, firm, platform, master SKU, listing title and SKU. */
export interface Group {
  date: string | null;
  firm: string;
  platform: string;
  master: string | null;
  product?: string | null;
  sku?: string | null;
  image?: string | null;
  orders: number;
  cancelled: number;
  returned: number;
  qty: number;
  value: number | null;
  /** Value of the returned orders (not cancelled), and the courier and customer return charges on them. */
  returnedValue?: number | null;
  charges?: number | null;
  unpriced: number;
}

const DAY = 86_400_000;
const asDate = (n: number) => new Date(n * DAY);
const short = (n: number) => asDate(n).toLocaleDateString("en-GB", { day: "2-digit", month: "short", timeZone: "UTC" });

/** First day of the period holding day n, moved back by `back` periods. */
export function periodStart(n: number, period: Period, back = 0): number {
  if (period === "day") return n - back;
  if (period === "week") return n - ((n + 3) % 7) - 7 * back; // day 0 was a Thursday
  const d = asDate(n);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - back, 1) / DAY;
}

function label(start: number, period: Period): string {
  if (period === "day") return short(start);
  if (period === "week") return `${short(start)} – ${short(start + 6)}`;
  return asDate(start).toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });
}

function total(groups: Group[]) {
  const sum = (f: (g: Group) => number) => groups.reduce((n, g) => n + f(g), 0);
  const orders = sum((g) => g.orders), cancelled = sum((g) => g.cancelled), returned = sum((g) => g.returned);
  const value = sum((g) => g.value ?? 0), returnedValue = sum((g) => g.returnedValue ?? 0), charges = sum((g) => g.charges ?? 0);
  const pieces = sum((g) => g.qty);
  return {
    orders, cancelled, returned, net: orders - cancelled, value: Math.round(value), unpriced: sum((g) => g.unpriced),
    pieces,
    /** Value per piece, from the sales of the kept and returned orders alike. */
    perPiece: pieces ? Math.round((value / pieces) * 100) / 100 : null,
    returnedValue: Math.round(returnedValue),
    charges: Math.round(charges),
    /** What the sales left after returns and return charges. */
    money: Math.round(value - returnedValue - charges),
  };
}

/** The SKUs under one master SKU in the range, most money first. */
function skusOf(groups: Group[], master: string) {
  const found = new Map<string, Group[]>();
  for (const g of groups) {
    if ((g.master ?? "") !== master) continue;
    const sku = g.sku?.trim() || "No SKU";
    found.set(sku, [...(found.get(sku) ?? []), g]);
  }
  return [...found].map(([sku, list]) => ({ sku, ...total(list) })).sort((a, b) => b.money - a.money || a.sku.localeCompare(b.sku));
}

const LISTINGS = 20;
const KEYWORDS = 30;
// Words that say nothing about what is sold.
const PLAIN = new Set("and are for from has its the this that with without your you our all any not new".split(" "));

/** The words of a listing title worth comparing, each once. */
export function titleWords(title: string): string[] {
  const words = title.toLowerCase().replace(/['’]s\b/g, "").match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  return [...new Set(words.filter((w) => w.length >= 3 && !/^\d+$/.test(w) && !PLAIN.has(w)))];
}

/**
 * The listings (one title on one firm's account on one site) with the most net
 * orders, their SKUs, and the words their titles share.
 */
export function bestListings(groups: Group[]) {
  const found = new Map<string, Group[]>();
  for (const g of groups) {
    const title = g.product?.trim();
    if (!title) continue;
    const key = [g.firm, g.platform, title].join("\u001f");
    found.set(key, [...(found.get(key) ?? []), g]);
  }
  const listings = [...found.values()]
    .map((list) => {
      const bySku = new Map<string, Group[]>();
      for (const g of list) bySku.set(g.sku?.trim() || "No SKU", [...(bySku.get(g.sku?.trim() || "No SKU") ?? []), g]);
      return {
        title: list[0]!.product!.trim(),
        firm: list[0]!.firm,
        platform: list[0]!.platform,
        image: list.find((g) => g.image)?.image ?? null,
        skus: [...bySku].map(([sku, rows]) => ({ sku, net: total(rows).net })).sort((a, b) => b.net - a.net || a.sku.localeCompare(b.sku)),
        ...total(list),
      };
    })
    .filter((l) => l.net > 0)
    .sort((a, b) => b.net - a.net || b.value - a.value || a.title.localeCompare(b.title))
    .slice(0, LISTINGS);

  const words = new Map<string, { word: string; listings: number; orders: number }>();
  for (const l of listings) {
    for (const word of titleWords(l.title)) {
      const w = words.get(word) ?? { word, listings: 0, orders: 0 };
      w.listings += 1;
      w.orders += l.net;
      words.set(word, w);
    }
  }
  const keywords = [...words.values()].sort((a, b) => b.orders - a.orders || b.listings - a.listings || a.word.localeCompare(b.word)).slice(0, KEYWORDS);
  return { listings, keywords };
}

/**
 * @param today day number of today
 * @param since day number the app began collecting; earlier periods may be incomplete
 */
export function buildReport(groups: Group[], period: Period, today: number, since: number | null) {
  const dated = groups.flatMap((g) => {
    const day = dayNumber(g.date);
    return day === null ? [] : [{ ...g, day }];
  });
  const between = (from: number, to: number) => dated.filter((g) => g.day >= from && g.day <= to);

  // This day, week and month so far, each against the same number of days of the one before.
  const cards = (["day", "week", "month"] as const).map((p) => {
    const start = periodStart(today, p);
    const before = periodStart(today, p, 1);
    const end = Math.min(before + (today - start), start - 1);
    return { period: p, now: total(between(start, today)), before: total(between(before, end)), beforePartial: since !== null && before < since };
  });

  const periods = Array.from({ length: SHOWN[period] }, (_, back) => {
    const start = periodStart(today, period, back);
    const end = back === 0 ? today : periodStart(today, period, back - 1) - 1;
    return { label: label(start, period), current: back === 0, partial: since !== null && start < since, ...total(between(start, end)) };
  }).reverse();

  const range = between(periodStart(today, period, SHOWN[period] - 1), today);
  const by = (key: (g: Group) => string) => {
    const found = new Map<string, Group[]>();
    for (const g of range) found.set(key(g), [...(found.get(key(g)) ?? []), g]);
    return [...found].map(([name, list]) => ({ name, qty: list.reduce((n, g) => n + g.qty, 0), ...total(list) }));
  };
  return {
    cards,
    periods,
    ...bestListings(range),
    masters: by((g) => g.master ?? "").filter((m) => m.name && m.orders > m.cancelled)
      .sort((a, b) => b.orders - b.cancelled - (a.orders - a.cancelled) || a.name.localeCompare(b.name)).slice(0, 10)
      .map((m) => ({ ...m, skus: skusOf(range, m.name) })),
    unmappedOrders: range.filter((g) => !g.master).reduce((n, g) => n + g.orders - g.cancelled, 0),
    sources: by((g) => `${g.firm}\u001f${g.platform}`).sort((a, b) => b.orders - a.orders)
      .map(({ name, ...t }) => ({ firm: name.split("\u001f")[0]!, platform: name.split("\u001f")[1]!, ...t })),
    undated: groups.filter((g) => dayNumber(g.date) === null).reduce((n, g) => n + g.orders, 0),
  };
}

export async function ordersReport(db: D1Database, query: URLSearchParams, now = Date.now()) {
  const asked = query.get("period");
  const period: Period = asked === "week" || asked === "month" ? asked : "day";
  const firm = query.get("firm") || null;
  const platform = query.get("platform") || null;
  const [{ results }, first, firms] = await Promise.all([
    db.prepare(
      `SELECT order_date AS date, orders.firm AS firm, platform, ${MASTER_OF_ORDER} AS master, product, sku, MAX(i.url) AS image, COUNT(*) AS orders,
         SUM(status IS 'Cancelled') AS cancelled,
         0 AS returned,
         SUM(CASE WHEN status IS NOT 'Cancelled' THEN COALESCE(qty, 1) ELSE 0 END) AS qty,
         SUM(CASE WHEN status IS NOT 'Cancelled' THEN ${VALUE} END) AS value,
         0 AS returnedValue,
         0 AS charges,
         SUM(status IS NOT 'Cancelled' AND (price IS NULL OR price <= 0)) AS unpriced
       FROM orders LEFT JOIN order_images i ON i.firm = orders.firm AND i.sub_order_id = orders.sub_order_id
       WHERE (?1 IS NULL OR orders.firm = ?1) AND (?2 IS NULL OR platform = ?2)
       GROUP BY 1, 2, 3, 4, 5, 6
       UNION ALL
       SELECT ${CAME_BACK} AS date, orders.firm AS firm, platform, ${MASTER_OF_ORDER} AS master, product, sku, MAX(i.url) AS image, 0 AS orders,
         0 AS cancelled,
         COUNT(*) AS returned,
         0 AS qty,
         0 AS value,
         SUM(${VALUE}) AS returnedValue,
         SUM(COALESCE(courier_return_charge, 0) + COALESCE(customer_return_charge, 0)) AS charges,
         0 AS unpriced
       FROM orders LEFT JOIN order_images i ON i.firm = orders.firm AND i.sub_order_id = orders.sub_order_id
       WHERE (?1 IS NULL OR orders.firm = ?1) AND (?2 IS NULL OR platform = ?2) AND status IS NOT 'Cancelled' AND ${CAME_BACK_ONLY}
       GROUP BY 1, 2, 3, 4, 5, 6`,
    ).bind(firm, platform).all<Group>(),
    db.prepare("SELECT MIN(created_at) AS at FROM devices").first<{ at: string | null }>(),
    listFirms(db),
  ]);
  const since = first?.at ? formatSheetDate(Date.parse(first.at)) : null;
  return {
    period,
    since,
    firms: firms.map((f) => f.name),
    platforms: SITES.map((s) => s.platform),
    ...buildReport(results, period, dayNumber(formatSheetDate(now))!, dayNumber(since)),
  };
}
