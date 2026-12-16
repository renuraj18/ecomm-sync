import type { OrderPatch } from "./types.js";

/** Amazon orders still to ship that have no tracking number yet; the extension reads each one's order page. */
export async function amazonNeedingTracking(db: D1Database, firm: string): Promise<string[]> {
  const { results } = await db
    .prepare(
      `SELECT sub_order_id FROM orders WHERE firm = ? AND platform = 'Amazon' AND status IN ('Pending', 'Ready to Ship')
         AND (awb IS NULL OR awb = '') ORDER BY order_date DESC LIMIT 200`,
    )
    .bind(firm)
    .all<{ sub_order_id: string }>();
  return results.map((r) => r.sub_order_id);
}

/**
 * Meesho gives a parcel a packet id once it is scanned as packed in Meesho's own panel. An open
 * order with one moves to Packed here (stock and label count as done), logged once. The packet id
 * is also kept as a code of the order, so scanning it finds the order.
 */
export async function savePackets(db: D1Database, firm: string, patches: OrderPatch[], at: string): Promise<number> {
  const rows = patches.filter((p) => (p.platform ?? "Meesho") === "Meesho" && p.packetId && p.status !== "Shipped" && p.status !== "Cancelled");
  const open = `EXISTS (SELECT 1 FROM orders WHERE firm = ?1 AND sub_order_id = ?2 AND status IN ('Pending', 'Ready to Ship'))`;
  for (let i = 0; i < rows.length; i += 25) {
    await db.batch(
      rows.slice(i, i + 25).flatMap((p) => [
        db
          .prepare(
            `INSERT INTO order_events (firm, sub_order_id, event, source, at) SELECT ?1, ?2, 'packed', 'Meesho packet ' || ?3, ?4
             WHERE ${open} AND NOT EXISTS (SELECT 1 FROM order_steps WHERE firm = ?1 AND sub_order_id = ?2 AND packed_at IS NOT NULL)`,
          )
          .bind(firm, p.subOrderId, p.packetId, at),
        db
          .prepare(
            `INSERT INTO order_steps (firm, sub_order_id, stock, stock_at, label_at, packed_at) SELECT ?1, ?2, 'in', ?4, ?4, ?4 WHERE ${open}
             ON CONFLICT (firm, sub_order_id) DO UPDATE SET stock = 'in', stock_at = COALESCE(stock_at, excluded.stock_at),
               label_at = COALESCE(label_at, excluded.label_at), packed_at = COALESCE(packed_at, excluded.packed_at)`,
          )
          .bind(firm, p.subOrderId, p.packetId, at),
        db
          .prepare(`INSERT INTO order_codes (firm, code, sub_order_id) VALUES (?1, UPPER(?3), ?2) ON CONFLICT (firm, code) DO UPDATE SET sub_order_id = excluded.sub_order_id`)
          .bind(firm, p.subOrderId, p.packetId),
      ]),
    );
  }
  // A cancelled or shipped parcel keeps its packet id as a code too, so scanning its packet
  // finds it (and a cancelled one says so) even when its tracking number was never read.
  const closed = patches.filter((p) => (p.platform ?? "Meesho") === "Meesho" && p.packetId && (p.status === "Shipped" || p.status === "Cancelled"));
  for (let i = 0; i < closed.length; i += 50) {
    await db.batch(
      closed.slice(i, i + 50).map((p) =>
        db
          .prepare(`INSERT INTO order_codes (firm, code, sub_order_id) VALUES (?1, UPPER(?3), ?2) ON CONFLICT (firm, code) DO UPDATE SET sub_order_id = excluded.sub_order_id`)
          .bind(firm, p.subOrderId, p.packetId),
      ),
    );
  }
  return rows.length;
}

/**
 * Keeps whether Meesho's shipping label is downloaded for each order, as its
 * Ready to Ship tab shows it. Only that flag is refreshed; the order is left alone.
 */
export async function saveLabelFlags(db: D1Database, firm: string, patches: OrderPatch[], at: string): Promise<number> {
  const rows = patches.filter((p) => (p.platform ?? "Meesho") === "Meesho" && typeof p.labelDownloaded === "boolean");
  // Chunked: a batch takes a limited number of statements.
  for (let i = 0; i < rows.length; i += 50) {
    await db.batch(
      rows.slice(i, i + 50).map((p) =>
        db
          .prepare(
            `INSERT INTO label_downloads (firm, sub_order_id, downloaded, seen_at) VALUES (?, ?, ?, ?)
             ON CONFLICT (firm, sub_order_id) DO UPDATE SET downloaded = excluded.downloaded, seen_at = excluded.seen_at`,
          )
          .bind(firm, p.subOrderId, p.labelDownloaded ? 1 : 0, at),
      ),
    );
  }
  return rows.length;
}
