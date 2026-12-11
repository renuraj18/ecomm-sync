/**
 * Orders that have left a seller's "ready for pickup" list.
 *
 * Meesho and Amazon don't show a picked-up order anywhere a sync reliably reads,
 * so it would stay Ready to Ship for ever. When a sync brings the whole ready
 * list, any other Ready to Ship order of that firm and platform has been picked
 * up. A list that is only partly there changes nothing. Pure except
 * markLeftReady.
 */
import { extract, pageKindFromUrl } from "./extract.js";
import type { OrderRow } from "./types.js";

/** One response holding all or part of a ready list. */
export interface ReadyPart {
  platform: OrderRow["platform"];
  /** The list's size as the site reports it; 0 when this response doesn't say. */
  total: number;
  ids: string[];
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

function amazonPart(body: unknown, pageUrl: string, apiUrl: string): ReadyPart | null {
  let api: URL;
  try {
    api = new URL(apiUrl, pageUrl);
  } catch {
    return null;
  }
  const q = api.searchParams;
  if (api.pathname !== "/orders-api/search" || q.get("orderStatus") !== "shipped" || q.get("program") !== "easyship" || q.get("offset") !== "0") return null;
  const { orders, total } = obj(body);
  if (!Array.isArray(orders) || typeof total !== "number" || orders.length !== total) return null;
  // Easy Ship's "shipped" search lists the orders waiting for pickup. Anything else means it changed.
  if (!orders.every((o) => obj(o).orderFulfillmentStatus === "WaitingForPickUp")) return null;
  return { platform: "Amazon", total, ids: extract(body, pageUrl).patches.map((p) => p.subOrderId) };
}

/**
 * Whether a Meesho order list is the whole tab, not a filtered view or a search.
 * Meesho echoes the request's filter inside the base64 cursor of its answer; the whole tab
 * has no filter, or one whose every value is null. A list whose filter can't be read is not
 * trusted, so a dispatch-date filter or a search for one order never passes for the whole list.
 */
export function meeshoUnfiltered(body: unknown): boolean {
  const cursor = obj(body).cursor;
  if (typeof cursor !== "string" || !cursor) return false;
  let filter: unknown;
  try {
    filter = (JSON.parse(atob(cursor)) as Record<string, unknown>).filter;
  } catch {
    return false;
  }
  if (filter === null) return true;
  if (!filter || typeof filter !== "object") return false;
  return Object.values(filter).every((v) => v === null);
}

function meeshoPart(body: unknown, pageUrl: string, apiUrl: string): ReadyPart | null {
  const page = pageKindFromUrl(pageUrl);
  if (page.kind !== "orders" || page.status !== "Ready to Ship") return null;
  if (!/\/api\/fulfillment\/orders(\?|$)/.test(apiUrl)) return null;
  if (!meeshoUnfiltered(body)) return null;
  const total = obj(body).total_count;
  if (typeof total !== "number") return null;
  return { platform: "Meesho", total, ids: extract(body, pageUrl).patches.map((p) => p.subOrderId) };
}

/** A cheap look at the addresses, so other responses aren't parsed for nothing. */
export function mayBeReadyList(pageUrl: string, apiUrl: string): boolean {
  return apiUrl.includes("orderStatus=shipped") || (pageUrl.includes("/orders/ready-to-ship") && apiUrl.includes("/api/fulfillment/orders"));
}

export function readyPart(body: unknown, pageUrl: string, apiUrl: string): ReadyPart | null {
  if (pageUrl.startsWith("https://sellercentral.amazon.in/")) return amazonPart(body, pageUrl, apiUrl);
  if (pageUrl.startsWith("https://supplier.meesho.com/")) return meeshoPart(body, pageUrl, apiUrl);
  return null;
}

/**
 * The complete ready lists among the responses of one request, by platform.
 * Meesho splits its list over several responses, only one of which gives the
 * total. An empty Meesho list can't be told from an empty last page, so it is
 * never taken as complete; an empty Amazon list says so itself.
 */
export function completeLists(parts: ReadyPart[]): Map<OrderRow["platform"], string[]> {
  const out = new Map<OrderRow["platform"], string[]>();
  for (const platform of new Set(parts.map((p) => p.platform))) {
    const own = parts.filter((p) => p.platform === platform);
    const ids = [...new Set(own.flatMap((p) => p.ids))];
    const totals = [...new Set(own.map((p) => p.total).filter((t) => platform === "Amazon" || t > 0))];
    if (totals.length === 1 && totals[0] === ids.length) out.set(platform, ids);
  }
  return out;
}

/** Marks the firm's other Ready to Ship orders on that platform as Shipped. */
export async function markLeftReady(db: D1Database, firm: string, platform: string, ids: string[]): Promise<number> {
  const res = await db
    .prepare(
      // Rank 2, not 3: a provisional Shipped that a later Ready to Ship read can still move back.
      `UPDATE orders SET status = 'Shipped', status_rank = 2, breaching = 0, dirty = 1, updated_at = ?,
         shipped_at = COALESCE(shipped_at, ?)
       WHERE firm = ? AND platform = ? AND status = 'Ready to Ship'
         AND sub_order_id NOT IN (SELECT value FROM json_each(?))`,
    )
    .bind(new Date().toISOString(), new Date().toISOString(), firm, platform, JSON.stringify(ids))
    .run();
  return res.meta.changes;
}
