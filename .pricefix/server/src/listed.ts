/**
 * Open Flipkart orders that its order lists no longer show.
 *
 * After pickup Flipkart can leave an order out of every list for hours, so it
 * would stay "Overdue" here. Nothing says what became of it, so its status is
 * kept and the screens say to check it on Flipkart. Pure except saveListed.
 */
import { extractFlipkart } from "./flipkart.js";

/** How far behind the latest list read an order may be: more than one 30-minute sync, so one failed page marks nothing. */
export const UNLISTED_AFTER_MINUTES = 45;

/** SQL on a row of `orders`: 1 when it is open and the syncs have stopped seeing it. */
export const UNLISTED = `(CASE WHEN platform = 'Flipkart' AND status IN ('Pending', 'Ready to Ship') THEN COALESCE(
  julianday((SELECT s.at FROM order_listed s WHERE s.firm = orders.firm AND s.sub_order_id = ''))
  - julianday(COALESCE((SELECT s.at FROM order_listed s WHERE s.firm = orders.firm AND s.sub_order_id = orders.sub_order_id), orders.updated_at))
  > ${UNLISTED_AFTER_MINUTES} / 1440.0, 0) ELSE 0 END)`;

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
