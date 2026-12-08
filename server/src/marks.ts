import { UserError } from "./errors.js";
import { IMAGE_OF_ORDER } from "./images.js";
import { UNLISTED } from "./listed.js";

/**
 * Staff marks on orders: packed, in stock, or no stock. No mark means unpacked
 * and no stock, so "instock" is stored and "nostock" is the default. They live
 * only in this app: nothing is changed on the seller site or in the sheet.
 */
export const MARKS = ["packed", "instock", "nostock"] as const;

/** SQL for one column of the mark on a row of `orders`. */
export const markOfOrder = (column: "mark" | "marked_at") =>
  `(SELECT k.${column} FROM order_marks k WHERE k.firm = orders.firm AND k.sub_order_id = orders.sub_order_id)`;

/** Marks an order; no mark clears it. */
export async function markOrder(db: D1Database, input: { firm?: string; subOrderId?: string; mark?: string | null }) {
  const { firm, subOrderId } = input;
  const mark = input.mark || null;
  if (!firm || !subOrderId) throw new UserError("Say which order to mark.");
  if (mark !== null && !(MARKS as readonly string[]).includes(mark)) throw new UserError("Mark an order as packed, in stock or no stock.");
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
  sleeve?: string | null;
  qty: number | null;
  status: string;
  awb: string | null;
  courier: string | null;
  dispatch_date: string | null;
  mark: string | null;
  marked_at: string | null;
  image?: string | null;
  unlisted?: number;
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

const SIZE_ENDING = /[-_ ](XS|S|M|L|XL|XXL|XXXL|[2-6]XL|3[68]|4[02468])$/i;

/**
 * The size to pack. Meesho sends it; Flipkart and Amazon don't, so it is read
 * from the end of the SKU (SHIRT-…-FULL-XXL), one for each SKU in the order.
 */
export function sizeOf(size: string | null, sku: string | null): string | null {
  if (size) return size;
  // Some SKUs end in a design number after the size (…-FULL-XL-23): that number is tried last.
  const sizeIn = (s: string) => s.match(SIZE_ENDING)?.[1] ?? s.replace(/-\d{1,2}$/, "").match(SIZE_ENDING)?.[1];
  const found = (sku ?? "").split(",").flatMap((s) => sizeIn(s.trim())?.toUpperCase() ?? []);
  return found.join(" + ") || null;
}

/** "Full sleeve" or "Half sleeve" for a shirt, from the SKU (…-HALF-XL) or else the title; null when neither says. */
export function sleeveOf(sku: string | null, product: string | null): string | null {
  // A "half and top saree" is not a half-sleeve shirt.
  if (!/shirt/i.test(`${product} ${sku}`)) return null;
  const inSku = (sku ?? "").match(/(?<![a-z])(full|half)(?![a-z])/gi);
  const words = inSku ?? [...(product ?? "").matchAll(/(full|half)[\s-]*sleeve/gi)].map((m) => m[1]!);
  return [...new Set(words.map((w) => (w.toLowerCase() === "full" ? "Full sleeve" : "Half sleeve")))].join(" + ") || null;
}

/** Fills in the size and sleeve to pack on rows the screens show. */
export function addPackAs(rows: object[]): void {
  for (const r of rows as { size?: string | null; sku?: string | null; product?: string | null; sleeve?: string | null }[]) {
    r.size = sizeOf(r.size ?? null, r.sku ?? null);
    r.sleeve = sleeveOf(r.sku ?? null, r.product ?? null);
  }
}

const FIND = `SELECT firm, platform, sub_order_id, sku, product, size, qty, status, awb, courier, dispatch_date,
  ${markOfOrder("mark")} AS mark, ${markOfOrder("marked_at")} AS marked_at,
  ${IMAGE_OF_ORDER} AS image, ${UNLISTED} AS unlisted FROM orders`;

/** Open orders, as the Orders tab lists them: how many are packed. */
async function packingCounts(db: D1Database) {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS total, SUM(${markOfOrder("mark")} IS 'packed') AS packed,
         SUM(${markOfOrder("mark")} IN ('packed', 'instock')) AS instock
       FROM orders WHERE status IN ('Pending', 'Ready to Ship')`,
    )
    .first<{ total: number; packed: number | null; instock: number | null }>();
  const total = row?.total ?? 0, packed = row?.packed ?? 0, instock = row?.instock ?? 0;
  // Packing implies stock; an order with no mark has no stock.
  return { total, packed, nostock: total - instock, toPack: total - packed };
}

export const packingSummary = async (db: D1Database) => ({ counts: await packingCounts(db) });

/** The order lines a scanned or typed code stands for, in any status. */
export async function findLabel(db: D1Database, input: { code?: string }) {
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
  if (!results.length) {
    // A scanner can add its own prefix or suffix to the code (such as "]C1"), so look for a
    // known tracking number or sub-order id inside the whole scanned text.
    const text = String(input.code ?? "").trim().toUpperCase();
    ({ results } = await db
      .prepare(
        `${FIND} WHERE (LENGTH(awb) >= 8 AND instr(?1, UPPER(awb)) > 0)
           OR instr(?1, UPPER(sub_order_id)) > 0
           OR EXISTS (SELECT 1 FROM order_codes c WHERE c.firm = orders.firm AND c.sub_order_id = orders.sub_order_id
                      AND LENGTH(c.code) >= 8 AND instr(?1, c.code) > 0)`,
      )
      .bind(text)
      .all<Scanned>());
    byTracking = results.length > 0;
  }
  addPackAs(results);
  return { code: candidates[0]!, orders: results, byTracking };
}

/** A scanned courier label: finds its order and marks it packed when that is safe. */
export async function scanLabel(db: D1Database, input: { code?: string }) {
  const { code, orders, byTracking } = await findLabel(db, input);
  const { outcome, mark } = judge(orders, byTracking);
  for (const l of mark) await markOrder(db, { firm: l.firm, subOrderId: l.sub_order_id, mark: "packed" });
  return {
    outcome,
    code,
    orders,
    marked: mark.map((l) => ({ firm: l.firm, subOrderId: l.sub_order_id, before: l.mark })),
    counts: await packingCounts(db),
  };
}
