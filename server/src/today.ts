import { listFirms } from "./config.js";
import { formatSheetDate } from "./dates.js";

const SITES = [
  { platform: "Meesho", origin: "https://supplier.meesho.com/" },
  { platform: "Flipkart", origin: "https://seller.flipkart.com/" },
  { platform: "Amazon", origin: "https://sellercentral.amazon.in/" },
];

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

interface OpenRow {
  platform: string;
  firm: string;
  sub_order_id: string;
  sku: string | null;
  product: string | null;
  size: string | null;
  qty: number | null;
  status: string;
  dispatch_date: string | null;
  breaching: number;
}

/** Open orders with their urgency, earliest dispatch date first (undated last). */
export function openOrders(rows: OpenRow[], today: string) {
  const last = Number.MAX_SAFE_INTEGER;
  return rows
    .map(({ breaching, ...r }) => ({ ...r, urgency: urgencyOf(r.dispatch_date, breaching === 1, today) }))
    .sort((a, b) => (dayNumber(a.dispatch_date) ?? last) - (dayNumber(b.dispatch_date) ?? last) || a.firm.localeCompare(b.firm));
}

const IS_RETURN = "(status LIKE 'Return%' OR return_type IS NOT NULL)";
const IS_CLAIM = "(status LIKE 'Claim%' OR claim_status IS NOT NULL OR claim_raised = 'Yes')";

/**
 * The admin Overview and Mobile screens: per firm, orders placed today (India time) and everything
 * currently Pending or Ready to Ship; the open orders that are breaching or
 * pending; and the latest returns and claims. Counts are order lines
 * (sub-orders). The Overview also lists today's orders.
 */
export async function todaySummary(db: D1Database, now = Date.now()) {
  const date = formatSheetDate(now);
  const { results: counts } = await db
    .prepare(
      `SELECT firm, platform, COUNT(*) AS total,
         SUM(order_date = ?1) AS today,
         SUM(status = 'Pending') AS pending,
         SUM(status = 'Ready to Ship') AS ready,
         SUM(order_date IS NULL AND status IN ('Pending', 'Ready to Ship')) AS undated
       FROM orders GROUP BY firm, platform`,
    )
    .bind(date)
    .all<{ firm: string; platform: string; total: number; today: number | null; pending: number | null; ready: number | null; undated: number | null }>();
  const cases = SITES.map((s) => `WHEN page_url LIKE '${s.origin}%' THEN '${s.platform}'`).join(" ");
  const { results: seen } = await db
    .prepare(`SELECT firm, CASE ${cases} END AS platform, MAX(created_at) AS at FROM captures GROUP BY 1, 2`)
    .all<{ firm: string; platform: string; at: string }>();
  const { results: orders } = await db
    .prepare(
      `SELECT firm, platform, sub_order_id, sku, product, size, qty, price, status, dispatch_date
       FROM orders WHERE order_date = ? ORDER BY firm, platform, sub_order_id DESC LIMIT 500`,
    )
    .bind(date)
    .all<Record<string, string | number | null>>();
  const { results: openRows } = await db
    .prepare(
      `SELECT firm, platform, sub_order_id, sku, product, size, qty, status, dispatch_date, breaching
       FROM orders WHERE status IN ('Pending', 'Ready to Ship') LIMIT 1000`,
    )
    .all<OpenRow>();
  const { results: returns } = await db
    .prepare(
      `SELECT firm, platform, sub_order_id, sku, product, size, qty, status, return_type, delivery_status,
         courier_return_charge, customer_return_charge, claim_raised, claim_status, claim_date, updated_at,
         ${IS_RETURN} AS is_return, ${IS_CLAIM} AS is_claim
       FROM orders WHERE ${IS_RETURN} OR ${IS_CLAIM} ORDER BY updated_at DESC, sub_order_id DESC LIMIT 100`,
    )
    .all<Record<string, string | number | null>>();
  const returnCounts = await db
    .prepare(
      `SELECT SUM(status IN ('Return in transit', 'Return requested')) AS inTransit, SUM(status = 'Returned') AS delivered,
         SUM(status = 'Claim open') AS claimsOpen FROM orders`,
    )
    .first<{ inTransit: number | null; delivered: number | null; claimsOpen: number | null }>();

  // Every firm gets a Meesho row, and a row for each other site that is set up or has orders.
  const firms = await listFirms(db);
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
        today: c?.today ?? 0,
        pending: c?.pending ?? 0,
        ready: c?.ready ?? 0,
        total: c?.total ?? 0,
        undated: c?.undated ?? 0,
        lastDataAt: seen.find((x) => x.firm === firm && x.platform === platform)?.at ?? null,
      }];
    });
  });
  const open = openOrders(openRows, date);
  return {
    date,
    rows,
    orders,
    breaching: open.filter((o) => o.urgency !== "ontime"),
    pending: open.filter((o) => o.status === "Pending"),
    returns,
    returnCounts: {
      inTransit: returnCounts?.inTransit ?? 0,
      delivered: returnCounts?.delivered ?? 0,
      claimsOpen: returnCounts?.claimsOpen ?? 0,
    },
  };
}
