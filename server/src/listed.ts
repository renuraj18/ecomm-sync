/**
 * Open Flipkart orders that its order lists no longer show.
 *
 * After pickup Flipkart can leave an order out of every list for hours, so it
 * would stay "Overdue" here. A Ready to Ship order that has dropped off the
 * lists has been picked up (Seller Hub shows it In Transit), so it is marked
 * Shipped, as Meesho and Amazon orders that leave their ready lists are. A
 * Pending one has no such meaning: it keeps its status and the screens say to
 * check it on Flipkart. Pure except saveListed and markUnlistedShipped.
 */
import { extractFlipkart } from "./flipkart.js";

/** How far behind the latest list read an order may be: more than one 30-minute sync, so one failed page marks nothing. */
export const UNLISTED_AFTER_MINUTES = 45;

/** SQL on a row of `orders`: 1 when the syncs have stopped seeing it on Flipkart's lists. */
const GONE = `COALESCE(
  julianday((SELECT s.at FROM order_listed s WHERE s.firm = orders.firm AND s.sub_order_id = ''))
  - julianday(COALESCE((SELECT s.at FROM order_listed s WHERE s.firm = orders.firm AND s.sub_order_id = orders.sub_order_id), orders.updated_at))
  > ${UNLISTED_AFTER_MINUTES} / 1440.0, 0)`;

/** SQL on a row of `orders`: 1 when it is open and the syncs have stopped seeing it. */
export const UNLISTED = `(CASE WHEN platform = 'Flipkart' AND status IN ('Pending', 'Ready to Ship') THEN ${GONE} ELSE 0 END)`;

/**
 * Marks the firm's Flipkart Ready to Ship orders that have dropped off the lists as Shipped.
 * Rank 2, not 3: a provisional Shipped that a later Ready to Ship read moves back, and a
 * cancellation or a real In Transit / Completed read replaces.
 */
export async function markUnlistedShipped(db: D1Database, firm: string, at: string): Promise<number> {
  const res = await db
    .prepare(
      `UPDATE orders SET status = 'Shipped', status_rank = 2, breaching = 0, dirty = 1, updated_at = ?1,
         shipped_at = COALESCE(shipped_at, ?1)
       WHERE firm = ?2 AND platform = 'Flipkart' AND status = 'Ready to Ship' AND ${GONE}`,
    )
    .bind(at, firm)
    .run();
  return res.meta.changes;
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

/**
 * What one response of a Flipkart order list says: the open orders on it, and
 * whether a sync read a whole list. Null for any other response. Pages a person
 * opens can be searched or filtered, so only the sync's own address counts.
 */
export function listedOrders(body: unknown, pageUrl: string): { open: string[]; wholeList: boolean } | null {
  if (!pageUrl.startsWith("https://seller.flipkart.com/")) return null;
  const groups = obj(obj(obj(body).data).filteredShipmentGroups);
  if (!Array.isArray(groups.shipmentGroups)) return null;
  const open = extractFlipkart(body)
    .filter((p) => p.status === "Pending" || p.status === "Ready to Ship")
    .map((p) => p.subOrderId);
  return { open, wholeList: pageUrl.includes("#dashboard/my-orders") && obj(groups.pageInfo).hasMore === false };
}

export async function saveListed(db: D1Database, firm: string, open: Iterable<string>, wholeList: boolean, at: string): Promise<void> {
  const save = db.prepare(
    `INSERT INTO order_listed (firm, sub_order_id, at) VALUES (?, ?, ?)
     ON CONFLICT (firm, sub_order_id) DO UPDATE SET at = excluded.at`,
  );
  const ids = [...new Set([...open, ...(wholeList ? [""] : [])])];
  for (let i = 0; i < ids.length; i += 50) await db.batch(ids.slice(i, i + 50).map((id) => save.bind(firm, id, at)));
}
