import { UserError } from "./errors.js";
import { listFirms } from "./config.js";
import { formatSheetDate } from "./dates.js";
import { IMAGE_OF_ORDER } from "./images.js";
import { UNLISTED } from "./listed.js";
import { addPackAs, scanTally, stageOf, STEP_COLUMNS, type Stage } from "./marks.js";
import { shippedSince, urgencyOf, VALUE } from "./today.js";

/**
 * The order board: every open order in its stage (New, Stock, Label, Packed), the orders
 * dispatched today, the parcels cancelled after packing, and the two to-do lists:
 *
 *  - Needs a check: a label was downloaded or scanned while stock was never confirmed.
 *  - Labels to print: orders in Stock whose label is not downloaded or scanned yet.
 */

const LABEL_DOWNLOADED = `(SELECT l.downloaded FROM label_downloads l WHERE l.firm = orders.firm AND l.sub_order_id = orders.sub_order_id)`;
// The newest refused label scan since stock was last set, if any.
const REFUSED_AT = `(SELECT MAX(e.at) FROM order_events e WHERE e.firm = orders.firm AND e.sub_order_id = orders.sub_order_id AND e.event IN ('refused_label', 'refused_pack')
  AND e.at > COALESCE((SELECT s.stock_at FROM order_steps s WHERE s.firm = orders.firm AND s.sub_order_id = orders.sub_order_id), ''))`;
// Whether Meesho gave the parcel a packet id (it was scanned as packed on Meesho's portal). Meesho's only kept codes are packet ids.
const MEESHO_PACKET = `(CASE WHEN orders.platform = 'Meesho' THEN EXISTS (SELECT 1 FROM order_codes c WHERE c.firm = orders.firm AND c.sub_order_id = orders.sub_order_id) END)`;

const COLUMNS = `firm, platform, sub_order_id, sku, product, size, qty, ${VALUE} AS value, status, courier, awb, order_date, dispatch_date, shipped_at, breaching,
  ${UNLISTED} AS unlisted, ${IMAGE_OF_ORDER} AS image, ${LABEL_DOWNLOADED} AS label_downloaded, ${REFUSED_AT} AS refused_at, ${STEP_COLUMNS},
  (SELECT s.pulled_at FROM order_steps s WHERE s.firm = orders.firm AND s.sub_order_id = orders.sub_order_id) AS pulled_at,
  ${MEESHO_PACKET} AS meesho_packet,
  (SELECT t.time FROM order_times t WHERE t.firm = orders.firm AND t.sub_order_id = orders.sub_order_id) AS order_time`;

export interface BoardRow {
  firm: string;
  platform: string;
  sub_order_id: string;
  sku: string | null;
  status: string;
  courier: string | null;
  dispatch_date: string | null;
  breaching?: number;
  unlisted?: number;
  label_downloaded?: number | null;
  refused_at?: string | null;
  stock?: string | null;
  stock_at?: string | null;
  label_at?: string | null;
  packed_at?: string | null;
  pulled_at?: string | null;
  [k: string]: unknown;
}

/** Why an order needs a check, or null. Only New and On hold orders can need one. */
export function checkReason(o: BoardRow): string | null {
  const stage = stageOf(o);
  if (stage !== "new" && stage !== "hold") return null;
  const label = o.label_downloaded === 1 ? "Label downloaded" : o.refused_at ? "Label scanned" : null;
  if (!label) return null;
  return label + " · " + (stage === "hold" ? "marked No stock" : "stock not checked");
}

/** Who collects the parcel: the courier the site names, Amazon's own, or nobody yet. */
export function partnerOf(o: { courier: string | null; platform: string }): string {
  return o.courier?.trim() || (o.platform === "Amazon" ? "Amazon" : "Not assigned yet");
}

/** Shapes the rows for the board; exported for tests. */
export function shapeBoard(rows: BoardRow[], today: string) {
  const orders = rows.map(({ breaching, unlisted, ...o }) => {
    const stage: Stage = stageOf(o);
    const open = stage !== "dispatched" && stage !== "cancelled" && stage !== "closed";
    return {
      ...o,
      stage,
      partner: partnerOf(o),
      urgency: !open ? null : unlisted === 1 ? "check" : urgencyOf(o.dispatch_date, breaching === 1, today),
      check: checkReason(o),
      toPrint: stage === "stock" && o.label_downloaded !== 1,
      pull: stage === "cancelled" && Boolean(o.packed_at) && !o.pulled_at,
    };
  });
  addPackAs(orders);
  const counts: Record<string, number> = { new: 0, stock: 0, label: 0, pack: 0, hold: 0, dispatched: 0, check: 0, toPrint: 0, pull: 0 };
  for (const o of orders) {
    if (o.stage in counts && !o.pull) counts[o.stage]!++;
    if (o.check) counts.check!++;
    if (o.toPrint) counts.toPrint!++;
    if (o.pull) counts.pull!++;
  }
  // Open orders per delivery partner, busiest first, with how many are packed.
  const partners = new Map<string, { name: string; count: number; packed: number }>();
  for (const o of orders) {
    if (!["new", "stock", "label", "pack", "hold"].includes(o.stage)) continue;
    const p = partners.get(o.partner) ?? { name: o.partner, count: 0, packed: 0 };
    p.count++;
    if (o.stage === "pack") p.packed++;
    partners.set(o.partner, p);
  }
  const byPartner = [...partners.values()].sort(
    (a, b) => Number(a.name === "Not assigned yet") - Number(b.name === "Not assigned yet") || b.count - a.count || a.name.localeCompare(b.name),
  );
  return { orders, counts, partners: byPartner };
}

/** Everything the board and the phone screens show. */
export async function boardSummary(db: D1Database, now = Date.now(), who: string | null = null) {
  const today = formatSheetDate(now);
  const [{ results }, firms, tally] = await Promise.all([
    db
      .prepare(
        `SELECT ${COLUMNS} FROM orders
         WHERE status IN ('Pending', 'Ready to Ship')
            OR (status = 'Shipped' AND shipped_at >= ?1)
            OR (status = 'Cancelled' AND EXISTS (SELECT 1 FROM order_steps s WHERE s.firm = orders.firm AND s.sub_order_id = orders.sub_order_id
                 AND s.packed_at IS NOT NULL AND s.pulled_at IS NULL))
         LIMIT 2000`,
      )
      .bind(shippedSince(now))
      .all<BoardRow>(),
    listFirms(db),
    scanTally(db, now, who),
  ]);
  return {
    date: today,
    at: new Date(now).toISOString(),
    ...shapeBoard(results, today),
    tally,
    firms: firms.map((f) => ({ name: f.name, storeId: f.storeId })),
  };
}

/** One order's steps, newest last: for the order details sheet. */
export async function orderHistory(db: D1Database, firm: string | null, subOrderId: string | null) {
  if (!firm || !subOrderId) throw new UserError("Say which order.");
  const [order, { results }] = await Promise.all([
    db.prepare(`SELECT ${COLUMNS} FROM orders WHERE firm = ? AND sub_order_id = ?`).bind(firm, subOrderId).first<BoardRow>(),
    db
      .prepare("SELECT event, source, at, who FROM order_events WHERE firm = ? AND sub_order_id = ? ORDER BY at, id")
      .bind(firm, subOrderId)
      .all<{ event: string; source: string; at: string; who: string | null }>(),
  ]);
  if (!order) throw new UserError("That order is not here any more. Refresh the page.");
  const [shaped] = shapeBoard([order], formatSheetDate(Date.now())).orders;
  return { order: shaped, events: results };
}
