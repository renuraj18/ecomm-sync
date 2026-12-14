import { UserError } from "./errors.js";

/**
 * "Missing prices" on the admin Orders tab: orders with no price (blank or 0),
 * a way to ask the extension to look a SKU up on its next Meesho sync, and a
 * way to type a price in.
 *
 * A lookup asked for from admin is kept in price_lookups with this tried_at.
 * It sorts before every real time, so the normal "tried recently" check never
 * skips it, and the extension's own report after its search replaces it with
 * the real time.
 */
export const REQUESTED = "0000 requested";

export interface MissingPrice {
  platform: string;
  firm: string;
  subOrderId: string;
  sku: string | null;
  size: string | null;
  status: string | null;
  orderDate: string | null;
  /** "queued" (waiting for the next sync), "notfound" (looked up, no price), or null (never looked up). */
  lookup: "queued" | "notfound" | null;
  triedAt: string | null;
}

export async function missingPrices(db: D1Database, withCancelled: boolean): Promise<MissingPrice[]> {
  const { results } = await db
    .prepare(
      `SELECT o.platform, o.firm, o.sub_order_id, o.sku, o.size, o.status, o.order_date, l.tried_at
       FROM orders o LEFT JOIN price_lookups l ON l.firm = o.firm AND l.sku = o.sku
       WHERE (o.price IS NULL OR o.price = 0) AND (?1 OR COALESCE(o.status, '') <> 'Cancelled')
       ORDER BY o.updated_at DESC LIMIT 500`,
    )
    .bind(withCancelled ? 1 : 0)
    .all<{ platform: string; firm: string; sub_order_id: string; sku: string | null; size: string | null; status: string | null; order_date: string | null; tried_at: string | null }>();
  return results.map((r) => ({
    platform: r.platform,
    firm: r.firm,
    subOrderId: r.sub_order_id,
    sku: r.sku,
    size: r.size,
    status: r.status,
    orderDate: r.order_date,
    lookup: r.tried_at === REQUESTED ? "queued" : r.platform === "Meesho" && r.tried_at ? "notfound" : null,
    triedAt: r.tried_at === REQUESTED ? null : r.tried_at,
  }));
}

/** Queues Meesho SKUs for the extension to search on the next sync of their firm. */
export async function requestLookups(db: D1Database, input: { items?: unknown }): Promise<{ queued: number }> {
  const items = (Array.isArray(input.items) ? input.items : [])
    .map((i) => ({ firm: String(i?.firm ?? "").trim(), sku: String(i?.sku ?? "").trim().slice(0, 120) }))
    .filter((i) => i.firm && i.sku);
  if (!items.length) throw new UserError("Nothing to look up.");
  const unique = [...new Map(items.map((i) => [i.firm + "\u0000" + i.sku, i])).values()].slice(0, 500);
  const stmts = unique.map((i) =>
    db
      .prepare(
        `INSERT INTO price_lookups (firm, sku, tried_at) VALUES (?, ?, ?)
         ON CONFLICT (firm, sku) DO UPDATE SET tried_at = excluded.tried_at`,
      )
      .bind(i.firm, i.sku, REQUESTED),
  );
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
  return { queued: unique.length };
}

/** SKUs queued from admin for this firm, oldest first. */
export async function requestedSkus(db: D1Database, firm: string, limit: number): Promise<string[]> {
  const { results } = await db
    .prepare("SELECT sku FROM price_lookups WHERE firm = ? AND tried_at = ? ORDER BY sku LIMIT ?")
    .bind(firm, REQUESTED, limit)
    .all<{ sku: string }>();
  return results.map((r) => r.sku);
}

/**
 * A price typed in on admin: fills every blank order of that firm, marketplace,
 * SKU and size, and for Meesho keeps it as the SKU's price for later orders.
 */
export async function saveOrderPrice(
  db: D1Database,
  input: { platform?: unknown; firm?: unknown; sku?: unknown; size?: unknown; price?: unknown },
): Promise<{ filled: number }> {
  const platform = String(input.platform ?? "").trim();
  const firm = String(input.firm ?? "").trim();
  const sku = String(input.sku ?? "").trim();
  const size = String(input.size ?? "").trim();
  const price = Number(input.price);
  if (!platform || !firm || !sku) throw new UserError("This order has no SKU, so its price can't be saved.");
  if (!(Number.isFinite(price) && price > 0)) throw new UserError("Price must be a number above 0.");
  const now = new Date().toISOString();
  const stmts = [
    db
      .prepare(
        `UPDATE orders SET price = ?1, dirty = 1, updated_at = ?2
         WHERE firm = ?3 AND platform = ?4 AND sku = ?5 AND COALESCE(size, '') = ?6 AND (price IS NULL OR price = 0)`,
      )
      .bind(price, now, firm, platform, sku, size),
  ];
  if (platform === "Meesho") {
    stmts.push(
      db
        .prepare(
          `INSERT INTO prices (firm, sku, size, price, updated_at) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (firm, sku, size) DO UPDATE SET price = excluded.price, updated_at = excluded.updated_at`,
        )
        .bind(firm, sku, size, price, now),
      db.prepare("DELETE FROM price_lookups WHERE firm = ? AND sku = ? AND tried_at = ?").bind(firm, sku, REQUESTED),
    );
  }
  const [res] = await db.batch(stmts);
  return { filled: res?.meta.changes ?? 0 };
}
