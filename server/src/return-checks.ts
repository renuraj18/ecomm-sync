/**
 * Returns scanned in by staff, and their notes. A scan finds the return by its tracking number or
 * order ID (or, typed, its SKU), marks it received with who and when, and shows what to put back
 * on the shelf. Nothing is sent to the marketplaces.
 */
import { UserError } from "./errors.js";
import { IMAGE_OF_ORDER } from "./images.js";
import { addPackAs, findLabel } from "./marks.js";
import { shippedSince } from "./today.js";

/** Quick notes offered beside the comment box. */
export const QUICK_NOTES = ["Good, resell", "Damaged", "Stained", "Wrong item inside", "Parts missing", "Used / worn", "Empty box"];
const MAX_NOTE = 1000;

export type ReceiveOutcome = "done" | "already" | "notreturn" | "choose" | "unknown";

export interface ReturnLine {
  firm: string;
  platform: string;
  sub_order_id: string;
  sku: string | null;
  product: string | null;
  size: string | null;
  qty: number | null;
  status: string | null;
  return_type: string | null;
  awb: string | null;
  courier: string | null;
  image: string | null;
  charge: number | null;
  received_at: string | null;
  received_by: string | null;
  note: string | null;
  tags: string | null;
}

export const isReturnLine = (l: Pick<ReturnLine, "status" | "return_type">) =>
  l.status !== "Cancelled" && (/^(Return|Claim)/.test(l.status ?? "") || l.return_type !== null);

/**
 * What a scan means. Every return line not yet received is marked (one parcel can hold all the lines
 * of an order). A SKU typed in can match several returns: then staff choose one.
 */
export function judgeReceive(lines: ReturnLine[], bySku = false): { outcome: ReceiveOutcome; mark: ReturnLine[] } {
  if (!lines.length) return { outcome: "unknown", mark: [] };
  const returns = lines.filter(isReturnLine);
  if (!returns.length) return { outcome: "notreturn", mark: [] };
  const pending = returns.filter((l) => !l.received_at);
  if (!pending.length) return { outcome: "already", mark: [] };
  const orders = new Set(pending.map((l) => `${l.firm}\n${l.sub_order_id.replace(/_\d+$/, "")}`));
  if (bySku && orders.size > 1) return { outcome: "choose", mark: [] };
  return { outcome: "done", mark: pending };
}

const LINE = `SELECT orders.firm AS firm, platform, orders.sub_order_id AS sub_order_id, sku, product, size, qty, status, return_type, awb, courier,
  ${IMAGE_OF_ORDER} AS image,
  CASE WHEN courier_return_charge IS NULL AND customer_return_charge IS NULL THEN NULL
    ELSE COALESCE(courier_return_charge, 0) + COALESCE(customer_return_charge, 0) END AS charge,
  k.received_at, k.received_by, k.note, k.tags
  FROM orders LEFT JOIN return_checks k ON k.firm = orders.firm AND k.sub_order_id = orders.sub_order_id`;

async function linesFor(db: D1Database, keys: { firm: string; sub_order_id: string }[]): Promise<ReturnLine[]> {
  if (!keys.length) return [];
  const { results } = await db
    .prepare(`${LINE} WHERE EXISTS (SELECT 1 FROM json_each(?1) j
       WHERE json_extract(j.value, '$[0]') = orders.firm AND json_extract(j.value, '$[1]') = orders.sub_order_id)`)
    .bind(JSON.stringify(keys.map((k) => [k.firm, k.sub_order_id])))
    .all<ReturnLine>();
  addPackAs(results);
  return results;
}

/** Scanned in today (India time), and returns the site says came back that nobody has scanned. */
export async function receiveTally(db: D1Database, now = Date.now(), who: string | null = null) {
  const row = await db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM return_checks WHERE received_at >= ?1) AS today,
         (SELECT COUNT(*) FROM return_checks WHERE received_at >= ?1 AND received_by = ?2) AS mine,
         (SELECT COUNT(*) FROM orders o LEFT JOIN return_checks k ON k.firm = o.firm AND k.sub_order_id = o.sub_order_id
           WHERE o.status = 'Returned' AND k.received_at IS NULL) AS notScanned`,
    )
    .bind(shippedSince(now), who)
    .first<{ today: number; mine: number; notScanned: number }>();
  return { today: row?.today ?? 0, mine: who ? row?.mine ?? 0 : null, notScanned: row?.notScanned ?? 0 };
}

async function markReceived(db: D1Database, lines: ReturnLine[], who: string, now: number) {
  const at = new Date(now).toISOString();
  await db.batch(lines.map((l) =>
    db.prepare(
      `INSERT INTO return_checks (firm, sub_order_id, received_at, received_by) VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT (firm, sub_order_id) DO UPDATE SET received_at = excluded.received_at, received_by = excluded.received_by`,
    ).bind(l.firm, l.sub_order_id, at, who),
  ));
  for (const l of lines) Object.assign(l, { received_at: at, received_by: who });
}

const whoOf = (who: unknown) => (typeof who === "string" && who.trim() ? who.trim().slice(0, 60) : "Admin");

/** A parcel scanned (or a code typed) at the Returns in desk. */
export async function scanReturn(db: D1Database, input: { code?: unknown; who?: unknown }, now = Date.now()) {
  const who = whoOf(input.who);
  const typed = String(input.code ?? "").trim();
  if (!typed) throw new UserError("Scan the label on the returned parcel, or type its order ID.");
  let lines: ReturnLine[] = [];
  let bySku = false;
  let code = typed.toUpperCase();
  if (typed.length >= 8) {
    const found = await findLabel(db, { code: typed });
    code = found.code;
    lines = await linesFor(db, found.orders);
  }
  if (!lines.length) {
    // A SKU typed in: returns of that SKU not yet scanned in.
    const { results } = await db
      .prepare(`${LINE} WHERE UPPER(TRIM(sku)) = ?1 AND (status LIKE 'Return%' OR status LIKE 'Claim%' OR return_type IS NOT NULL)
         AND status IS NOT 'Cancelled' AND k.received_at IS NULL ORDER BY orders.updated_at DESC LIMIT 20`)
      .bind(code)
      .all<ReturnLine>();
    addPackAs(results);
    lines = results;
    bySku = results.length > 0;
  }
  const { outcome, mark } = judgeReceive(lines, bySku);
  if (mark.length) await markReceived(db, mark, who, now);
  return { outcome, code, lines: lines.filter((l) => outcome === "notreturn" || isReturnLine(l)), marked: mark.map((l) => l.sub_order_id), tally: await receiveTally(db, now, who) };
}

function keyOf(input: { firm?: unknown; subOrderId?: unknown }) {
  const firm = typeof input.firm === "string" ? input.firm : "";
  const sub = typeof input.subOrderId === "string" ? input.subOrderId : "";
  if (!firm || !sub) throw new UserError("Which order? The firm and order ID are missing.");
  return { firm, sub_order_id: sub };
}

/** One order line marked received by hand: after "Mark received anyway" or choosing one of several. */
export async function receiveOne(db: D1Database, input: { firm?: unknown; subOrderId?: unknown; who?: unknown }, now = Date.now()) {
  const who = whoOf(input.who);
  const lines = await linesFor(db, [keyOf(input)]);
  if (!lines.length) throw new UserError("That order is not in the app.");
  const mark = lines.filter((l) => !l.received_at);
  if (mark.length) await markReceived(db, mark, who, now);
  return { outcome: (mark.length ? "done" : "already") as ReceiveOutcome, code: lines[0]!.sub_order_id, lines, marked: mark.map((l) => l.sub_order_id), tally: await receiveTally(db, now, who) };
}

/** Takes a scan back: the return is no longer received. Its note stays. */
export async function undoReceive(db: D1Database, input: { firm?: unknown; subOrderId?: unknown; who?: unknown }, now = Date.now()) {
  const k = keyOf(input);
  await db.prepare("UPDATE return_checks SET received_at = NULL, received_by = NULL WHERE firm = ?1 AND sub_order_id = ?2").bind(k.firm, k.sub_order_id).run();
  return { ok: true, tally: await receiveTally(db, now, whoOf(input.who)) };
}

export function cleanTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) return [];
  return [...new Set(tags.filter((t): t is string => typeof t === "string" && QUICK_NOTES.includes(t)))];
}

/** Saves the quick notes and comment on a return (received or not). Empty both to clear them. */
export async function saveReturnNote(db: D1Database, input: { firm?: unknown; subOrderId?: unknown; note?: unknown; tags?: unknown; who?: unknown }, now = Date.now()) {
  const k = keyOf(input);
  const note = typeof input.note === "string" ? input.note.trim().slice(0, MAX_NOTE) : "";
  const tags = cleanTags(input.tags);
  const empty = !note && !tags.length;
  await db
    .prepare(
      `INSERT INTO return_checks (firm, sub_order_id, note, tags, note_by, note_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
       ON CONFLICT (firm, sub_order_id) DO UPDATE SET note = excluded.note, tags = excluded.tags, note_by = excluded.note_by, note_at = excluded.note_at`,
    )
    .bind(k.firm, k.sub_order_id, note || null, tags.length ? JSON.stringify(tags) : null, empty ? null : whoOf(input.who), empty ? null : new Date(now).toISOString())
    .run();
  return { ok: true, note: note || null, tags };
}
