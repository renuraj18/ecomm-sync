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
