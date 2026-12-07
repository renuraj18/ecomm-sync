import { IMAGE_OF_ORDER } from "./images.js";
import { listFirms } from "./config.js";
import { formatSheetDate } from "./dates.js";
import { SITES } from "./sites.js";
import { MASTER_OF_ORDER } from "./sku-master.js";
import { markOfOrder } from "./marks.js";


export type Urgency = "overdue" | "today" | "soon" | "ontime";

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
}

/** Open orders with their urgency, earliest dispatch date first (undated last). */
export function openOrders(rows: OpenRow[], today: string) {
  const last = Number.MAX_SAFE_INTEGER;
  return rows
    .map(({ breaching, ...r }) => ({ ...r, urgency: urgencyOf(r.dispatch_date, breaching === 1, today) }))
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
const IN_TRANSIT = "status IN ('Return in transit', 'Return requested')";

function latestReturns(db: D1Database, where: string) {
  return db
    .prepare(
      `SELECT firm, platform, sub_order_id, sku, product, size, qty, status, return_type, delivery_status,
         courier_return_charge, customer_return_charge, claim_raised, claim_status, claim_date, updated_at,
         ${IMAGE_OF_ORDER} AS image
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
 * everything currently Pending or Ready to Ship, with their values; the open orders
 * for the KPI figures (without photos, SKU master or packing marks, which only the
 * Orders tab shows); and the return and claim counts. Counts are order lines
 * (sub-orders). Values leave out cancelled orders, and count the lines that have no price.
 */
export async function overviewSummary(db: D1Database, now = Date.now()) {
  const date = formatSheetDate(now);
  const [{ results: counts }, { results: seen }, { results: openRows }, returnCounts, firms] = await Promise.all([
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
           SUM(status = 'Ready to Ship' AND (price IS NULL OR price <= 0)) AS readyUnpriced
         FROM orders GROUP BY firm, platform`,
      )
      .bind(date)
      .all<{ firm: string; platform: string; total: number } & Record<(typeof SUMS)[number], number | null>>(),
    db
      .prepare("SELECT firm, platform, at FROM data_seen")
      .all<{ firm: string; platform: string; at: string }>(),
    db
      .prepare(
        `SELECT firm, platform, sub_order_id, ${VALUE} AS value, status, courier, dispatch_date, breaching
         FROM orders WHERE status IN ('Pending', 'Ready to Ship') LIMIT 1000`,
      )
      .all<OpenRow>(),
    returnCountsOf(db),
    listFirms(db),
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
  return { date, rows, ...splitOpen(openRows, date), returnCounts: shapeReturnCounts(returnCounts) };
}

/** The admin Orders tab: today's orders and the open ones, with photos, SKU master and packing marks. */
export async function ordersSummary(db: D1Database, now = Date.now()) {
  const date = formatSheetDate(now);
  const [{ results: orders }, { results: openRows }] = await Promise.all([
    db
      .prepare(
        `SELECT firm, platform, sub_order_id, sku, product, size, qty, price, ${VALUE} AS value, status, order_date, dispatch_date, ${MASTER_OF_ORDER} AS master, ${IMAGE_OF_ORDER} AS image,
           ${TIME_OF_ORDER} AS order_time
         FROM orders WHERE order_date = ? ORDER BY firm, platform, sub_order_id DESC LIMIT 500`,
      )
      .bind(date)
      .all<Record<string, string | number | null>>(),
    db
      .prepare(
        `SELECT firm, platform, sub_order_id, sku, product, size, qty, ${VALUE} AS value, status, courier, order_date, dispatch_date, breaching, ${MASTER_OF_ORDER} AS master,
           ${markOfOrder("mark")} AS mark, ${markOfOrder("marked_at")} AS marked_at, ${IMAGE_OF_ORDER} AS image,
           ${TIME_OF_ORDER} AS order_time
         FROM orders WHERE status IN ('Pending', 'Ready to Ship') LIMIT 1000`,
      )
      .all<OpenRow>(),
  ]);
  return { date, orders, ...splitOpen(openRows, date) };
}

/** The admin Returns tab: the latest RTO returns, customer returns, other returns and claims, with counts. */
export async function returnsSummary(db: D1Database) {
  const [{ results: rto }, { results: customer }, { results: other }, { results: claims }, returnCounts] = await Promise.all([
    latestReturns(db, RETURN_KINDS.rto),
    latestReturns(db, RETURN_KINDS.customer),
    latestReturns(db, RETURN_KINDS.other),
    latestReturns(db, IS_CLAIM),
    returnCountsOf(db),
  ]);
  return { returns: { rto, customer, other }, claims, returnCounts: shapeReturnCounts(returnCounts) };
}
