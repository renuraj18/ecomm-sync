import { listFirms } from "./config.js";
import { formatSheetDate } from "./dates.js";
import { SITES } from "./sites.js";
import { MASTER_OF_ORDER } from "./sku-master.js";
import { dayNumber, IS_RETURN, VALUE } from "./today.js";

/**
 * Orders over time for the Reports tab. An order (one sub-order) counts on the
 * day it was placed, India time; weeks run Monday to Sunday. Cancelled and
 * returned orders are counted apart, and values leave out cancelled ones.
 */

export type Period = "day" | "week" | "month";
const SHOWN: Record<Period, number> = { day: 30, week: 12, month: 12 };

/** Orders of one day, firm, platform and master SKU. */
export interface Group {
  date: string | null;
  firm: string;
  platform: string;
  master: string | null;
  orders: number;
  cancelled: number;
  returned: number;
  qty: number;
  value: number | null;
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
  return { orders, cancelled, returned, net: orders - cancelled - returned, value: Math.round(sum((g) => g.value ?? 0)), unpriced: sum((g) => g.unpriced) };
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
    masters: by((g) => g.master ?? "").filter((m) => m.name && m.orders > m.cancelled)
      .sort((a, b) => b.orders - b.cancelled - (a.orders - a.cancelled) || a.name.localeCompare(b.name)).slice(0, 10),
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
      `SELECT order_date AS date, firm, platform, ${MASTER_OF_ORDER} AS master, COUNT(*) AS orders,
         SUM(status IS 'Cancelled') AS cancelled,
         SUM(status IS NOT 'Cancelled' AND COALESCE(${IS_RETURN}, 0)) AS returned,
         SUM(CASE WHEN status IS NOT 'Cancelled' THEN COALESCE(qty, 1) ELSE 0 END) AS qty,
         SUM(CASE WHEN status IS NOT 'Cancelled' THEN ${VALUE} END) AS value,
         SUM(status IS NOT 'Cancelled' AND (price IS NULL OR price <= 0)) AS unpriced
       FROM orders WHERE (?1 IS NULL OR firm = ?1) AND (?2 IS NULL OR platform = ?2)
       GROUP BY 1, 2, 3, 4`,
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
