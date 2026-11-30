import { formatSheetDate } from "./dates.js";
import { listFirms } from "./config.js";

/** Orders come from the Meesho supplier panel only. */
export const PLATFORM = "Meesho";

/**
 * The admin Overview: per firm and platform, orders placed today (India time)
 * and everything currently Pending or Ready to Ship, whatever day it was placed.
 * Counts are order lines (sub-orders).
 */
export async function todaySummary(db: D1Database, now = Date.now()) {
  const date = formatSheetDate(now);
  const { results: counts } = await db
    .prepare(
      `SELECT firm, COUNT(*) AS total,
         SUM(order_date = ?1) AS today,
         SUM(status = 'Pending') AS pending,
         SUM(status = 'Ready to Ship') AS ready,
         SUM(order_date IS NULL AND status IN ('Pending', 'Ready to Ship')) AS undated
       FROM orders GROUP BY firm`,
    )
    .bind(date)
    .all<{ firm: string; total: number; today: number | null; pending: number | null; ready: number | null; undated: number | null }>();
  const { results: seen } = await db
    .prepare("SELECT firm, MAX(created_at) AS at FROM captures GROUP BY firm")
    .all<{ firm: string; at: string }>();
  const { results: orders } = await db
    .prepare(
      `SELECT firm, sub_order_id, sku, product, size, qty, price, status, dispatch_date
       FROM orders WHERE order_date = ? ORDER BY firm, sub_order_id DESC LIMIT 500`,
    )
    .bind(date)
    .all<Record<string, string | number | null>>();

  // Every firm gets a row, including one with no orders yet.
  const names = new Set([...(await listFirms(db)).map((f) => f.name), ...counts.map((c) => c.firm)]);
  const rows = [...names].sort().map((firm) => {
    const c = counts.find((x) => x.firm === firm);
    return {
      firm,
      platform: PLATFORM,
      today: c?.today ?? 0,
      pending: c?.pending ?? 0,
      ready: c?.ready ?? 0,
      total: c?.total ?? 0,
      undated: c?.undated ?? 0,
      lastDataAt: seen.find((x) => x.firm === firm)?.at ?? null,
    };
  });
  return { date, rows, orders: orders.map((o) => ({ ...o, platform: PLATFORM })) };
}
