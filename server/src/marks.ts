import { UserError } from "./errors.js";
import { IMAGE_OF_ORDER } from "./images.js";

/**
 * Staff marks on orders: packed, or no stock. They live only in this app:
 * nothing is changed on the seller site or in the sheet.
 */
export const MARKS = ["packed", "nostock"] as const;

/** SQL for one column of the mark on a row of `orders`. */
export const markOfOrder = (column: "mark" | "marked_at") =>
  `(SELECT k.${column} FROM order_marks k WHERE k.firm = orders.firm AND k.sub_order_id = orders.sub_order_id)`;

/** Marks an order; no mark clears it. */
export async function markOrder(db: D1Database, input: { firm?: string; subOrderId?: string; mark?: string | null }) {
  const { firm, subOrderId } = input;
  const mark = input.mark || null;
  if (!firm || !subOrderId) throw new UserError("Say which order to mark.");
  if (mark !== null && !(MARKS as readonly string[]).includes(mark)) throw new UserError("Mark an order as packed or no stock.");
  if (!(await db.prepare("SELECT 1 FROM orders WHERE firm = ? AND sub_order_id = ?").bind(firm, subOrderId).first())) {
    throw new UserError("That order is not here any more. Refresh the page.");
  }
  await (mark
    ? db.prepare(`INSERT INTO order_marks (firm, sub_order_id, mark, marked_at) VALUES (?, ?, ?, ?)
        ON CONFLICT (firm, sub_order_id) DO UPDATE SET mark = excluded.mark, marked_at = excluded.marked_at`)
        .bind(firm, subOrderId, mark, new Date().toISOString())
    : db.prepare("DELETE FROM order_marks WHERE firm = ? AND sub_order_id = ?").bind(firm, subOrderId)
  ).run();
  return { mark };
}

/* ---------------- packing by scanning the courier label ---------------- */

export interface Scanned {
  firm: string;
  platform: string;
  sub_order_id: string;
  sku: string | null;
  product: string | null;
  size: string | null;
  qty: number | null;
  status: string;
  awb: string | null;
  courier: string | null;
  dispatch_date: string | null;
  mark: string | null;
  marked_at: string | null;
  image?: string | null;
}

export type Outcome = "packed" | "already" | "cancelled" | "closed" | "unknown" | "choose";
const OPEN = ["Pending", "Ready to Ship"];

/**
 * The texts a scan may stand for. A label's square code can hold several
 * values in one, so its parts are tried too.
 */
export function scanCandidates(code: string): string[] {
  const whole = code.trim().toUpperCase();
  const parts = whole.split(/[^A-Z0-9_-]+/).filter((p) => p.length >= 10 && /\d{6}/.test(p));
  return [...new Set([whole, ...parts])].filter((c) => c.length >= 8 && c.length <= 40).slice(0, 12);
}

/** What a scan means for the order lines it found, and which of them to mark packed. */
export function judge(lines: Scanned[], byTracking: boolean): { outcome: Outcome; mark: Scanned[] } {
  if (!lines.length) return { outcome: "unknown", mark: [] };
  const open = lines.filter((l) => OPEN.includes(l.status));
  if (!open.length) return { outcome: lines.every((l) => l.status === "Cancelled") ? "cancelled" : "closed", mark: [] };
  // An order number can cover several parcels: only a tracking number says which one this is.
  if (!byTracking && new Set(open.map((l) => l.awb ?? l.sub_order_id)).size > 1) return { outcome: "choose", mark: [] };
  const todo = open.filter((l) => l.mark !== "packed");
  return todo.length ? { outcome: "packed", mark: todo } : { outcome: "already", mark: [] };
}

const FIND = `SELECT firm, platform, sub_order_id, sku, product, size, qty, status, awb, courier, dispatch_date,
  ${markOfOrder("mark")} AS mark, ${markOfOrder("marked_at")} AS marked_at,
  ${IMAGE_OF_ORDER} AS image FROM orders`;

/** Orders that still have to leave: how many are packed. */
async function packingCounts(db: D1Database) {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS total, SUM(${markOfOrder("mark")} IS 'packed') AS packed, SUM(${markOfOrder("mark")} IS 'nostock') AS nostock
       FROM orders WHERE status = 'Ready to Ship'`,
    )
    .first<{ total: number; packed: number | null; nostock: number | null }>();
  const total = row?.total ?? 0, packed = row?.packed ?? 0, nostock = row?.nostock ?? 0;
  return { total, packed, nostock, toPack: total - packed - nostock };
}

export const packingSummary = async (db: D1Database) => ({ counts: await packingCounts(db) });

/** A scanned courier label: finds its order and marks it packed when that is safe. */
export async function scanLabel(db: D1Database, input: { code?: string }) {
  const candidates = scanCandidates(String(input.code ?? ""));
  if (!candidates.length) throw new UserError("Scan the barcode on the courier label.");
  const list = JSON.stringify(candidates);
  let byTracking = true;
  let { results } = await db.prepare(`${FIND} WHERE UPPER(awb) IN (SELECT value FROM json_each(?1))`).bind(list).all<Scanned>();
  if (!results.length) {
    byTracking = false;
    // The sub-order id, or the order number without its line suffix.
    ({ results } = await db
      .prepare(
        `${FIND} WHERE EXISTS (SELECT 1 FROM json_each(?1) c WHERE UPPER(sub_order_id) = c.value
           OR substr(UPPER(sub_order_id), 1, length(c.value) + 1) = c.value || '_')`,
      )
      .bind(list)
      .all<Scanned>());
  }
  const { outcome, mark } = judge(results, byTracking);
  for (const l of mark) await markOrder(db, { firm: l.firm, subOrderId: l.sub_order_id, mark: "packed" });
  return {
    outcome,
    code: candidates[0]!,
    orders: results,
    marked: mark.map((l) => ({ firm: l.firm, subOrderId: l.sub_order_id, before: l.mark })),
    counts: await packingCounts(db),
  };
}
