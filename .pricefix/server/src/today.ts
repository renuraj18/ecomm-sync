import { IMAGE_OF_ORDER } from "./images.js";
import { listFirms } from "./config.js";
import { formatSheetDate } from "./dates.js";
import { SITES } from "./sites.js";
import { MASTER_OF_ORDER } from "./sku-master.js";
import { addPackAs, markOfOrder } from "./marks.js";
import { UNLISTED } from "./listed.js";


/** "check": Flipkart no longer lists the order, so how pressing it is can't be told. */
export type Urgency = "overdue" | "today" | "soon" | "ontime" | "check";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** 30-Nov-2026 as a sortable number; null when there is no readable date. */
export function dayNumber(date: string | null): number | null {
  const m = date?.match(/^(\d{2})-([A-Za-z]{3})-(\d{4})$/);
  const month = m ? MONTHS.indexOf(m[2]!) : -1;
  return m && month >= 0 ? Date.UTC(Number(m[3]), month, Number(m[1])) / 86_400_000 : null;
}

/** How pressing an order that still has to ship is. */
export function urgencyOf(dispatch: string | null, flagged: boolean, today: string): Urgency {
  const due = dayNumber(dispatch);
  const now = dayNumber(today)!;
  if (due !== null && due < now) return "overdue";
  if (due === now) return "today";
  return flagged ? "soon" : "ontime";
}

/** The per-platform figures that are zero when a platform has no orders. */
const SUMS = [
  "today", "pending", "ready", "undated",
  "todayValue", "pendingValue", "readyValue",
  "todayUnpriced", "pendingUnpriced", "readyUnpriced",
  "cancelled", "cancelledValue", "cancelledUnpriced", "shippedToday",
] as const;

interface OpenRow {
  platform: string;
  firm: string;
  sub_order_id: string;
  sku: string | null;
  product: string | null;
  size: string | null;
  qty: number | null;
  status: string;
  courier?: string | null;
  master?: string | null;
  mark?: string | null;
  marked_at?: string | null;
  order_date?: string | null;
  dispatch_date: string | null;
  value?: number | null;
  breaching: number;
  unlisted?: number;
}

/** Open orders with their urgency, earliest dispatch date first (undated last). */
export function openOrders(rows: OpenRow[], today: string) {
  const last = Number.MAX_SAFE_INTEGER;
  return rows
    .map(({ breaching, unlisted, ...r }) => ({ ...r, urgency: unlisted === 1 ? ("check" as const) : urgencyOf(r.dispatch_date, breaching === 1, today) }))
    .sort((a, b) => (dayNumber(a.dispatch_date) ?? last) - (dayNumber(b.dispatch_date) ?? last) || a.firm.localeCompare(b.firm));
}

const TIME_OF_ORDER = `(SELECT t.time FROM order_times t WHERE t.firm = orders.firm AND t.sub_order_id = orders.sub_order_id)`;

export const IS_RETURN = "(status LIKE 'Return%' OR return_type IS NOT NULL)";
const IS_CLAIM = "(status LIKE 'Claim%' OR claim_status IS NOT NULL OR claim_raised = 'Yes')";
// Returns by who sent the parcel back: the courier (RTO) or the customer. Some sites don't say.
const IS_RTO = "COALESCE(return_type, '') LIKE 'Courier return%'";
const IS_CUSTOMER = "COALESCE(return_type, '') LIKE 'Customer return%'";
const RETURN_KINDS = {
  rto: IS_RTO,
  customer: IS_CUSTOMER,
  other: `${IS_RETURN} AND NOT ${IS_RTO} AND NOT ${IS_CUSTOMER}`,
};
export const IN_TRANSIT = "status IN ('Return in transit', 'Return requested')";

function latestReturns(db: D1Database, where: string) {
  return db
    .prepare(
      `SELECT firm, platform, sub_order_id, sku, product, size, qty, status, return_type, delivery_status,
         courier_return_charge, customer_return_charge, claim_raised, claim_status, claim_date, updated_at,
         ${IMAGE_OF_ORDER} AS image,
         (SELECT r.date FROM order_returns r WHERE r.firm = orders.firm AND r.sub_order_id = orders.sub_order_id) AS raised_date,
         (SELECT r.seen_at FROM order_returns r WHERE r.firm = orders.firm AND r.sub_order_id = orders.sub_order_id) AS raised_at,
         (SELECT rc.date FROM order_received rc WHERE rc.firm = orders.firm AND rc.sub_order_id = orders.sub_order_id) AS received_date,
         (SELECT e.date FROM order_expected e WHERE e.firm = orders.firm AND e.sub_order_id = orders.sub_order_id) AS expected_date
       FROM orders WHERE ${where} ORDER BY updated_at DESC, sub_order_id DESC LIMIT 100`,
    )
    .all<Record<string, string | number | null>>();
}

/**
 * What an order line is worth, in rupees. Meesho prices are per item; Amazon and
 * Flipkart prices already cover the whole line. NULL when no price is known.
 */
export const VALUE = `CASE WHEN price > 0 THEN price * (CASE WHEN platform = 'Meesho' THEN COALESCE(qty, 1) ELSE 1 END) END`;
const NEW_TODAY = "order_date = ?1 AND status IS NOT 'Cancelled'";

function returnCountsOf(db: D1Database) {
  return db
    .prepare(
      `SELECT ${Object.entries(RETURN_KINDS)
        .map(([k, is]) => `SUM(${is} AND ${IN_TRANSIT}) AS ${k}InTransit, SUM(${is} AND status = 'Returned') AS ${k}Delivered`)
        .join(", ")}, SUM(status = 'Claim open') AS claimsOpen FROM orders`,
    )
    .first<Record<string, number | null>>();
}

function shapeReturnCounts(c: Record<string, number | null> | null) {
  return {
    ...(Object.fromEntries(
      Object.keys(RETURN_KINDS).map((k) => [
        k,
        { inTransit: c?.[`${k}InTransit`] ?? 0, delivered: c?.[`${k}Delivered`] ?? 0 },
      ]),
    ) as Record<keyof typeof RETURN_KINDS, { inTransit: number; delivered: number }>),
    claimsOpen: c?.claimsOpen ?? 0,
  };
}

/** Pending and Ready to Ship orders with their urgency, split the way the screens show them. */
function splitOpen(rows: OpenRow[], date: string) {
  const open = openOrders(rows, date);
  return {
    breaching: open.filter((o) => o.urgency !== "ontime"),
    pending: open.filter((o) => o.status === "Pending"),
    ready: open.filter((o) => o.status === "Ready to Ship"),
  };
}

/**
 * The admin Overview tab: per firm and site, orders placed today (India time) and
 * everything currently Pending or Ready to Ship, and how many of today's are cancelled, with their values; the open orders
 * for the KPI figures (without photos or SKU master, which only the Orders tab shows);
 * how many of today's and of the cancelled orders are marked packed; and the return and claim counts. Counts are order lines
 * (sub-orders). Only the cancelled value includes cancelled orders; lines with no price are counted.
 */
export async function overviewSummary(db: D1Database, now = Date.now()) {
  const date = formatSheetDate(now);
  const [{ results: counts }, { results: seen }, { results: openRows }, returnCounts, firms, packed, labelCounts] = await Promise.all([
    db
      .prepare(
        `SELECT firm, platform, COUNT(*) AS total,
           SUM(order_date = ?1) AS today,
           SUM(status = 'Pending') AS pending,
           SUM(status = 'Ready to Ship') AS ready,
           SUM(order_date IS NULL AND status IN ('Pending', 'Ready to Ship')) AS undated,
           SUM(CASE WHEN ${NEW_TODAY} THEN ${VALUE} END) AS todayValue,
           SUM(CASE WHEN status = 'Pending' THEN ${VALUE} END) AS pendingValue,
           SUM(CASE WHEN status = 'Ready to Ship' THEN ${VALUE} END) AS readyValue,
           SUM(${NEW_TODAY} AND (price IS NULL OR price <= 0)) AS todayUnpriced,
           SUM(status = 'Pending' AND (price IS NULL OR price <= 0)) AS pendingUnpriced,
           SUM(status = 'Ready to Ship' AND (price IS NULL OR price <= 0)) AS readyUnpriced,
           SUM(status = 'Shipped' AND shipped_at >= ?3) AS shippedToday,
           SUM(status = 'Cancelled' AND cancelled_at >= ?2) AS cancelled,
           SUM(CASE WHEN status = 'Cancelled' AND cancelled_at >= ?2 THEN ${VALUE} END) AS cancelledValue,
           SUM(status = 'Cancelled' AND cancelled_at >= ?2 AND (price IS NULL OR price <= 0)) AS cancelledUnpriced
         FROM orders GROUP BY firm, platform`,
      )
      .bind(date, cancelledSince(now), shippedSince(now))
      .all<{ firm: string; platform: string; total: number } & Record<(typeof SUMS)[number], number | null>>(),
    db
      .prepare("SELECT firm, platform, at FROM data_seen")
      .all<{ firm: string; platform: string; at: string }>(),
    db
      .prepare(
        `SELECT firm, platform, sub_order_id, ${VALUE} AS value, status, courier, dispatch_date, breaching, ${markOfOrder("mark")} AS mark, ${UNLISTED} AS unlisted
         FROM orders WHERE status IN ('Pending', 'Ready to Ship') LIMIT 1000`,
      )
      .all<OpenRow>(),
    returnCountsOf(db),
    listFirms(db),
    db
      .prepare(
        `SELECT SUM(orders.order_date = ?1) AS today, SUM(orders.status = 'Cancelled' AND s.pulled_at IS NULL) AS cancelled
         FROM order_steps s CROSS JOIN orders ON orders.firm = s.firm AND orders.sub_order_id = s.sub_order_id
         WHERE s.packed_at IS NOT NULL`,
      )
      .bind(date)
      .first<{ today: number | null; cancelled: number | null }>(),
    // Meesho orders placed today that are not cancelled, by whether their label is downloaded.
    db
      .prepare(
        `SELECT SUM(l.downloaded = 1) AS downloaded, SUM(l.downloaded = 0) AS notDownloaded, SUM(l.downloaded IS NULL) AS unread
         FROM orders LEFT JOIN label_downloads l ON l.firm = orders.firm AND l.sub_order_id = orders.sub_order_id
         WHERE orders.platform = 'Meesho' AND orders.order_date = ?1 AND orders.status != 'Cancelled'`,
      )
      .bind(date)
      .first<{ downloaded: number | null; notDownloaded: number | null; unread: number | null }>(),
  ]);

  // Every firm gets a Meesho row, and a row for each other site that is set up or has orders.
  const names = new Set([...firms.map((f) => f.name), ...counts.map((c) => c.firm)]);
  const rows = [...names].sort().flatMap((firm) => {
    const settings = firms.find((f) => f.name === firm);
    const setUp: Record<string, boolean> = {
      Meesho: true,
      Flipkart: Boolean(settings?.flipkartAccount),
      Amazon: Boolean(settings?.amazonAccount),
    };
    return SITES.map((s) => s.platform).flatMap((platform) => {
      const c = counts.find((x) => x.firm === firm && x.platform === platform);
      if (!c && !setUp[platform]) return [];
      return [{
        firm,
        platform,
        ...(Object.fromEntries(SUMS.map((k) => [k, c?.[k] ?? 0])) as Record<(typeof SUMS)[number], number>),
        total: c?.total ?? 0,
        lastDataAt: seen.find((x) => x.firm === firm && x.platform === platform)?.at ?? null,
      }];
    });
  });
  return {
    date,
    rows,
    ...splitOpen(openRows, date),
    packed: { today: packed?.today ?? 0, cancelled: packed?.cancelled ?? 0 },
    labels: {
      downloaded: labelCounts?.downloaded ?? 0,
      notDownloaded: labelCounts?.notDownloaded ?? 0,
      unread: labelCounts?.unread ?? 0,
    },
    returnCounts: shapeReturnCounts(returnCounts),
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;
const IST_OFFSET_MS = 330 * 60 * 1000;

/**
 * The start of the cancellation window: midnight India time at the start of
 * yesterday, so the list covers yesterday and today. As the sync stores times (ISO, UTC).
 */
export function cancelledSince(now: number): string {
  return new Date(startOfDayIst(now) - DAY_MS).toISOString();
}

/** Midnight India time at the start of today, as epoch milliseconds. */
function startOfDayIst(now: number): number {
  return Math.floor((now + IST_OFFSET_MS) / DAY_MS) * DAY_MS - IST_OFFSET_MS;
}

/** Midnight India time at the start of today, as an ISO UTC string: the "shipped today" cutoff. */
export function shippedSince(now: number): string {
  return new Date(startOfDayIst(now)).toISOString();
}

/**
 * The admin Orders tab: today's orders and the open ones, with photos, SKU master and packing marks,
 * the orders cancelled after they were packed, and the orders cancelled in the last week.
 */
export async function ordersSummary(db: D1Database, now = Date.now()) {
  const date = formatSheetDate(now);
  const [{ results: orders }, { results: openRows }, { results: cancelledPacked }, { results: cancelledRecent }] = await Promise.all([
    db
      .prepare(
        `SELECT firm, platform, sub_order_id, sku, product, size, qty, price, ${VALUE} AS value, status, order_date, dispatch_date, awb, ${MASTER_OF_ORDER} AS master, ${IMAGE_OF_ORDER} AS image,
           ${TIME_OF_ORDER} AS order_time
         FROM orders WHERE order_date = ? ORDER BY order_time DESC, firm, platform, sub_order_id DESC LIMIT 500`,
      )
      .bind(date)
      .all<Record<string, string | number | null>>(),
    db
      .prepare(
        `SELECT firm, platform, sub_order_id, sku, product, size, qty, ${VALUE} AS value, status, courier, awb, order_date, dispatch_date, breaching, ${UNLISTED} AS unlisted, ${MASTER_OF_ORDER} AS master,
           ${markOfOrder("mark")} AS mark, ${markOfOrder("marked_at")} AS marked_at, ${IMAGE_OF_ORDER} AS image,
           (SELECT l.downloaded FROM label_downloads l WHERE l.firm = orders.firm AND l.sub_order_id = orders.sub_order_id) AS label_downloaded,
           ${TIME_OF_ORDER} AS order_time
         FROM orders WHERE status IN ('Pending', 'Ready to Ship') LIMIT 1000`,
      )
      .all<OpenRow>(),
    // Read from the marks, so the cancelled orders that were never packed are not gone through.
    db
      .prepare(
        `SELECT orders.firm, platform, orders.sub_order_id, sku, product, size, qty, ${VALUE} AS value, courier, awb, order_date, ${TIME_OF_ORDER} AS order_time, s.packed_at AS marked_at, ${IMAGE_OF_ORDER} AS image
         FROM order_steps s CROSS JOIN orders ON orders.firm = s.firm AND orders.sub_order_id = s.sub_order_id
         WHERE s.packed_at IS NOT NULL AND s.pulled_at IS NULL AND orders.status = 'Cancelled' ORDER BY s.packed_at DESC LIMIT 100`,
      )
      .all<Record<string, string | number | null>>(),
    // Cancelled in the last week, whatever their order date: the Cancelled tab lists these.
    db
      .prepare(
        `SELECT firm, platform, sub_order_id, sku, product, size, qty, price, ${VALUE} AS value, status, order_date, dispatch_date, awb, updated_at, ${MASTER_OF_ORDER} AS master, ${IMAGE_OF_ORDER} AS image,
           ${TIME_OF_ORDER} AS order_time
         FROM orders WHERE status = 'Cancelled' AND cancelled_at >= ? ORDER BY cancelled_at DESC LIMIT 300`,
      )
      .bind(cancelledSince(now))
      .all<Record<string, string | number | null>>(),
  ]);
  for (const rows of [orders, openRows, cancelledPacked, cancelledRecent]) addPackAs(rows);
  return { date, orders, cancelledPacked, cancelledRecent, ...splitOpen(openRows, date) };
}

export interface ClaimRow {
  firm: string;
  sub_order_id: string;
  ticket: string | null;
  status: string;
  issue: string | null;
  reply: string | null;
  reopen_till: string | null;
  can_reopen: number;
}

/** Days left to reopen a rejected claim (0 = today is the last), or null when it can't be. */
export function reopenDays(c: Pick<ClaimRow, "status" | "can_reopen" | "reopen_till">, today: string): number | null {
  const till = dayNumber(c.reopen_till);
  if (c.status !== "Rejected" || !c.can_reopen || till === null) return null;
  const left = till - dayNumber(today)!;
  return left >= 0 ? left : null;
}

export interface RaisedReturn {
  date: string;
  return_type: string | null;
  charge: number | null;
}

/** Returns raised in each of the last four 7-day stretches (oldest first), with the average charge. */
export function returnWeeks(rows: RaisedReturn[], today: string) {
  const now = dayNumber(today)!;
  return [3, 2, 1, 0].map((back) => {
    const to = now - back * 7;
    const inside = rows.filter((r) => {
      const day = dayNumber(r.date);
      return day !== null && day > to - 7 && day <= to;
    });
    const charged = inside.flatMap((r) => (r.charge && r.charge > 0 ? [r.charge] : []));
    const rto = inside.filter((r) => r.return_type?.startsWith("Courier return")).length;
    return {
      from: formatSheetDate((to - 6) * 86_400_000),
      to: formatSheetDate(to * 86_400_000),
      rto,
      customer: inside.filter((r) => r.return_type?.startsWith("Customer return")).length,
      charged: charged.length,
      chargeTotal: charged.reduce((a, b) => a + b, 0),
    };
  });
}

export interface ExpectedReturn {
  date: string;
  return_type: string | null;
}

/**
 * Returning parcels by expected day: overdue ones; each of the next 7 days (today first); then
 * 8 weeks in 7-day bars, covering Meesho's returns that come back more than a month out; then anything later.
 * Each bar has a `short` label for the chart.
 */
export function upcomingReturns(rows: ExpectedReturn[], today: string) {
  const now = dayNumber(today)!;
  const short = (ms: number) => formatSheetDate(ms).slice(0, 6).replace("-", " ");
  const bar = (label: string, short: string, inside: (day: number) => boolean) => {
    const hit = rows.filter((r) => {
      const day = dayNumber(r.date);
      return day !== null && inside(day);
    });
    const customer = hit.filter((r) => r.return_type?.startsWith("Customer return")).length;
    const rto = hit.filter((r) => r.return_type?.startsWith("Courier return")).length;
    return { label, short, customer, rto, other: hit.length - customer - rto };
  };
  const WEEKS = 8;
  const weeks = Array.from({ length: WEEKS }, (_, k) => {
    const from = now + 7 + 7 * k;
    return bar(`${formatSheetDate(from * 86_400_000)} to ${formatSheetDate((from + 6) * 86_400_000)}`, short(from * 86_400_000), (d) => d >= from && d <= from + 6);
  });
  const last = now + 7 + 7 * WEEKS - 1;
  return [
    bar("Late", "Late", (d) => d < now),
    ...[0, 1, 2, 3, 4, 5, 6].map((i) => bar(formatSheetDate((now + i) * 86_400_000), i === 0 ? "Today" : short((now + i) * 86_400_000), (d) => d === now + i)),
    ...weeks,
    bar("Later", "Later", (d) => d > last),
  ];
}

/** The admin Returns tab: the latest RTO returns, customer returns, other returns and claims, with counts. */
export async function returnsSummary(db: D1Database, now = Date.now()) {
  const today = formatSheetDate(now);
  const [{ results: rto }, { results: customer }, { results: other }, { results: claims }, returnCounts] = await Promise.all([
    latestReturns(db, RETURN_KINDS.rto),
    latestReturns(db, RETURN_KINDS.customer),
    latestReturns(db, RETURN_KINDS.other),
    latestReturns(db, IS_CLAIM),
    returnCountsOf(db),
  ]);
  const { results: raised } = await db
    .prepare(
      `SELECT r.date, o.return_type, o.customer_return_charge AS charge
       FROM order_returns r JOIN orders o ON o.firm = r.firm AND o.sub_order_id = r.sub_order_id`,
    )
    .all<RaisedReturn>();
  const { results: expected } = await db
    .prepare(
      `SELECT e.date, o.return_type FROM order_expected e
       JOIN orders o ON o.firm = e.firm AND o.sub_order_id = e.sub_order_id WHERE ${IN_TRANSIT}`,
    )
    .all<ExpectedReturn>();
  // One row per claim ever raised: a small table.
  const { results: details } = await db.prepare("SELECT * FROM order_claims").all<ClaimRow>();
  const byOrder = new Map(details.map((d) => [`${d.firm}\n${d.sub_order_id}`, d]));
  const withDetails = claims.map((c) => {
    const d = byOrder.get(`${c.firm}\n${c.sub_order_id}`);
    return { ...c, claim: d ? { ...d, daysLeft: reopenDays(d, today) } : null };
  });
  // Claims that can still be reopened come first, the closest deadline on top.
  const rank = (c: (typeof withDetails)[number]) => c.claim?.daysLeft ?? Number.MAX_SAFE_INTEGER;
  withDetails.sort((a, b) => rank(a) - rank(b));
  return { returns: { rto, customer, other }, claims: withDetails, weeks: returnWeeks(raised, today), upcoming: upcomingReturns(expected, today), returnCounts: shapeReturnCounts(returnCounts) };
}
