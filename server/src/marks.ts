import { UserError } from "./errors.js";
import { IMAGE_OF_ORDER } from "./images.js";
import { UNLISTED } from "./listed.js";

/**
 * The order workflow, kept only in this app (nothing changes on the seller site or in the sheet):
 *
 *   New -> Stock -> Label -> Pack
 *
 * Every open order starts in New. Staff press In stock (or No stock, which holds it).
 * The label's first scan moves it to Label; its second scan, while packing, to Pack.
 * Each step is logged in order_events, and a step can only be taken from the stage before it.
 */
export type Stage = "new" | "stock" | "label" | "pack" | "hold" | "dispatched" | "cancelled" | "closed";
export type Step = "label" | "pack";

export interface Steps {
  status: string | null;
  stock?: string | null;
  label_at?: string | null;
  packed_at?: string | null;
}

const OPEN = ["Pending", "Ready to Ship"];

/** Which stage an order is in. Cancelled and shipped orders are out of the workflow. */
export function stageOf(o: Steps): Stage {
  if (o.status === "Cancelled") return "cancelled";
  if (o.status === "Shipped") return "dispatched";
  if (!OPEN.includes(o.status ?? "")) return "closed";
  if (o.packed_at) return "pack";
  if (o.label_at) return "label";
  if (o.stock === "in") return "stock";
  if (o.stock === "none") return "hold";
  return "new";
}

/** SQL for one column of an order's steps, on a row of `orders`. */
export const stepOf = (column: "stock" | "stock_at" | "label_at" | "packed_at" | "pulled_at") =>
  `(SELECT s.${column} FROM order_steps s WHERE s.firm = orders.firm AND s.sub_order_id = orders.sub_order_id)`;

/** How many times the label was scanned again after its step was done. */
export const REPEATS_OF_ORDER = `(SELECT COUNT(*) FROM order_events e WHERE e.firm = orders.firm AND e.sub_order_id = orders.sub_order_id AND e.event LIKE 'repeat_%')`;

/** The step columns every screen that shows a stage selects. */
export const STEP_COLUMNS = `${stepOf("stock")} AS stock, ${stepOf("stock_at")} AS stock_at, ${stepOf("label_at")} AS label_at, ${stepOf("packed_at")} AS packed_at, ${REPEATS_OF_ORDER} AS repeats`;

/** Adds each row's stage. */
export function addStages<T extends Steps>(rows: T[]): (T & { stage: Stage })[] {
  return rows.map((r) => Object.assign(r, { stage: stageOf(r) }));
}

/**
 * The older Orders and Overview screens still read one "mark" per order: packed, instock or nostock.
 * It is worked out from the steps, so those screens agree with the order board.
 */
export const markOfOrder = (column: "mark" | "marked_at") =>
  column === "mark"
    ? `(SELECT CASE WHEN s.packed_at IS NOT NULL THEN 'packed' WHEN s.stock = 'in' THEN 'instock' WHEN s.stock = 'none' THEN 'nostock' END
        FROM order_steps s WHERE s.firm = orders.firm AND s.sub_order_id = orders.sub_order_id)`
    : `(SELECT COALESCE(s.packed_at, s.label_at, s.stock_at) FROM order_steps s WHERE s.firm = orders.firm AND s.sub_order_id = orders.sub_order_id)`;

/** The older Orders tab's Packed / In stock / No stock buttons, saved as steps (and logged). */
export async function markOrder(db: D1Database, input: { firm?: string; subOrderId?: string; mark?: string | null ; who?: string | null}) {
  const { firm, subOrderId } = input;
  const mark = input.mark || null;
  if (!firm || !subOrderId) throw new UserError("Say which order to mark.");
  if (mark !== null && !["packed", "instock", "nostock"].includes(mark)) throw new UserError("Mark an order as packed, in stock or no stock.");
  const row = await db.prepare("SELECT status, platform FROM orders WHERE firm = ? AND sub_order_id = ?").bind(firm, subOrderId).first<{ status: string | null; platform: string | null }>();
  if (!row) throw new UserError("That order is not here any more. Refresh the page.");
  if (mark === "packed" && row.platform === "Meesho") throw new UserError(MEESHO_PACKS_ON_PORTAL);
  if (mark === null && row.status === "Cancelled") return pulledFromPile(db, { firm, subOrderId, who: input.who }).then(() => ({ mark }));
  const at = new Date().toISOString();
  const upsert = (set: string, ...values: unknown[]) => [
    db.prepare("INSERT INTO order_steps (firm, sub_order_id) VALUES (?, ?) ON CONFLICT (firm, sub_order_id) DO NOTHING").bind(firm, subOrderId),
    db.prepare(`UPDATE order_steps SET ${set} WHERE firm = ? AND sub_order_id = ?`).bind(...values, firm, subOrderId),
  ];
  const steps =
    mark === "packed" ? upsert("stock = 'in', stock_at = COALESCE(stock_at, ?), label_at = COALESCE(label_at, ?), packed_at = ?", at, at, at)
    : mark === "instock" ? upsert("stock = 'in', stock_at = ?, packed_at = NULL", at)
    : mark === "nostock" ? upsert("stock = 'none', stock_at = ?, label_at = NULL, packed_at = NULL", at)
    : [db.prepare("DELETE FROM order_steps WHERE firm = ? AND sub_order_id = ?").bind(firm, subOrderId)];
  await db.batch([...steps, logEvent(db, firm, subOrderId, mark ? "mark_" + mark : "mark_cleared", "orders tab", at, input.who)]);
  return { mark };
}

/** who: the staff member's name, or "Admin"; left out for steps nobody pressed. */
const logEvent = (db: D1Database, firm: string, subOrderId: string, event: string, source: string, at: string, who: string | null = null) =>
  db.prepare("INSERT INTO order_events (firm, sub_order_id, event, source, at, who) VALUES (?, ?, ?, ?, ?, ?)").bind(firm, subOrderId, event, source, at, who);

async function readOrder(db: D1Database, firm?: string, subOrderId?: string) {
  if (!firm || !subOrderId) throw new UserError("Say which order.");
  const row = await db
    .prepare(`SELECT status, platform, ${stepOf("stock")} AS stock, ${stepOf("label_at")} AS label_at, ${stepOf("packed_at")} AS packed_at FROM orders WHERE firm = ? AND sub_order_id = ?`)
    .bind(firm, subOrderId)
    .first<Steps & { platform: string | null }>();
  if (!row) throw new UserError("That order is not here any more. Refresh the page.");
  return { firm, subOrderId, stage: stageOf(row), platform: row.platform };
}

/** In stock or No stock: only before the label is scanned. */
export async function setStock(db: D1Database, input: { firm?: string; subOrderId?: string; stock?: string ; who?: string | null}) {
  const { firm, subOrderId, stage } = await readOrder(db, input.firm, input.subOrderId);
  const stock = input.stock;
  if (stock !== "in" && stock !== "none") throw new UserError("Mark an order as in stock or no stock.");
  if (!["new", "stock", "hold"].includes(stage)) {
    throw new UserError(stage === "cancelled" || stage === "closed" ? "This order is no longer open." : "The label is already scanned. Undo that first.");
  }
  const at = new Date().toISOString();
  await db.batch([
    db
      .prepare(`INSERT INTO order_steps (firm, sub_order_id, stock, stock_at) VALUES (?, ?, ?, ?)
        ON CONFLICT (firm, sub_order_id) DO UPDATE SET stock = excluded.stock, stock_at = excluded.stock_at`)
      .bind(firm, subOrderId, stock, at),
    logEvent(db, firm, subOrderId, stock === "in" ? "stock_in" : "stock_none", "button", at, input.who),
  ]);
  return { stage: stock === "in" ? "stock" : "hold" };
}

/**
 * Needs a check, answered "found stock": the label is already printed, so the order goes
 * straight to Label (stock in, label done). Only from New or On hold.
 */
export async function foundStock(db: D1Database, input: { firm?: string; subOrderId?: string ; who?: string | null}) {
  const { firm, subOrderId, stage } = await readOrder(db, input.firm, input.subOrderId);
  if (stage !== "new" && stage !== "hold") throw new UserError("This order is not waiting for a stock check any more. Refresh the page.");
  const at = new Date().toISOString();
  await db.batch([
    db
      .prepare(`INSERT INTO order_steps (firm, sub_order_id, stock, stock_at, label_at) VALUES (?, ?, 'in', ?, ?)
        ON CONFLICT (firm, sub_order_id) DO UPDATE SET stock = 'in', stock_at = excluded.stock_at, label_at = excluded.label_at, packed_at = NULL`)
      .bind(firm, subOrderId, at, at),
    logEvent(db, firm, subOrderId, "found_stock", "button", at, input.who),
  ]);
  return { stage: "label" };
}

/**
 * A manual move, by dragging a card on the board or "Move to" on a phone: any open order to New, On hold,
 * Stock, Label or Packed. Times already set are kept; later steps are cleared. Logged as a manual move.
 */
export async function moveOrder(db: D1Database, input: { firm?: string; subOrderId?: string; to?: string ; who?: string | null}) {
  const { firm, subOrderId, stage, platform } = await readOrder(db, input.firm, input.subOrderId);
  const sets: Record<string, string> = {
    new: "stock = NULL, stock_at = NULL, label_at = NULL, packed_at = NULL",
    hold: "stock = 'none', stock_at = ?3, label_at = NULL, packed_at = NULL",
    stock: "stock = 'in', stock_at = COALESCE(stock_at, ?3), label_at = NULL, packed_at = NULL",
    label: "stock = 'in', stock_at = COALESCE(stock_at, ?3), label_at = COALESCE(label_at, ?3), packed_at = NULL",
    pack: "stock = 'in', stock_at = COALESCE(stock_at, ?3), label_at = COALESCE(label_at, ?3), packed_at = COALESCE(packed_at, ?3)",
  };
  const to = input.to ?? "";
  if (!sets[to]) throw new UserError("Move an order to New, On hold, Stock, Label or Packed.");
  if (!["new", "hold", "stock", "label", "pack"].includes(stage)) throw new UserError("This order is no longer open, so it cannot be moved.");
  if (stage === to) return { stage };
  if (to === "pack" && platform === "Meesho") throw new UserError(MEESHO_PACKS_ON_PORTAL);
  const at = new Date().toISOString();
  const set = sets[to]!;
  await db.batch([
    db.prepare("INSERT INTO order_steps (firm, sub_order_id) VALUES (?, ?) ON CONFLICT (firm, sub_order_id) DO NOTHING").bind(firm, subOrderId),
    db.prepare(`UPDATE order_steps SET ${set} WHERE firm = ?1 AND sub_order_id = ?2`).bind(firm, subOrderId, ...(set.includes("?3") ? [at] : [])),
    logEvent(db, firm, subOrderId, "moved_" + to, "manual", at, input.who),
  ]);
  return { stage: to };
}

/** Steps an order back one stage: Pack -> Label -> Stock -> New. Logged. */
export async function undoStep(db: D1Database, input: { firm?: string; subOrderId?: string ; who?: string | null}) {
  const { firm, subOrderId, stage } = await readOrder(db, input.firm, input.subOrderId);
  const undo: Record<string, [string, string]> = {
    pack: ["packed_at = NULL", "undo_pack"],
    label: ["label_at = NULL", "undo_label"],
    stock: ["stock = NULL, stock_at = NULL", "undo_stock"],
    hold: ["stock = NULL, stock_at = NULL", "undo_stock"],
  };
  const u = undo[stage];
  if (!u) throw new UserError("There is nothing to undo on this order.");
  const at = new Date().toISOString();
  await db.batch([
    db.prepare(`UPDATE order_steps SET ${u[0]} WHERE firm = ? AND sub_order_id = ?`).bind(firm, subOrderId),
    logEvent(db, firm, subOrderId, u[1], "button", at, input.who),
  ]);
  return { stage: ({ pack: "label", label: "stock", stock: "new", hold: "new" } as const)[stage as "pack"] };
}

/** A packed order that was cancelled has been taken out of the pickup pile. */
export async function pulledFromPile(db: D1Database, input: { firm?: string; subOrderId?: string ; who?: string | null}) {
  const { firm, subOrderId } = input;
  if (!firm || !subOrderId) throw new UserError("Say which order.");
  const at = new Date().toISOString();
  await db.batch([
    db.prepare("UPDATE order_steps SET pulled_at = ? WHERE firm = ? AND sub_order_id = ?").bind(at, firm, subOrderId),
    logEvent(db, firm, subOrderId, "pulled", "button", at, input.who),
  ]);
  return { ok: true };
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
  stock?: string | null;
  stock_at?: string | null;
  label_at?: string | null;
  packed_at?: string | null;
  repeats?: number;
  image?: string | null;
  unlisted?: number;
  label_downloaded?: number | null;
}

/**
 * What a scan did. done: the step was taken. already: that step was done before (a repeat scan).
 * nostock / onhold / nolabel: an earlier step is missing, so nothing moved.
 */
export type Outcome = "done" | "already" | "nostock" | "onhold" | "nolabel" | "cancelled" | "closed" | "unknown" | "choose" | "portal";

/** Meesho parcels are packed by scanning their packet on Meesho's own portal; the sync then moves them to Packed. */
export const MEESHO_PACKS_ON_PORTAL = "Meesho orders are packed by scanning the packet on the Meesho portal. It moves to Packed after the next sync.";

/**
 * The texts a scan may stand for. A label's square code can hold several
 * values in one, so its parts are tried too.
 */
export function scanCandidates(code: string): string[] {
  const whole = code.trim().toUpperCase();
  const parts = whole.split(/[^A-Z0-9_-]+/).filter((p) => p.length >= 10 && /\d{6}/.test(p));
  return [...new Set([whole, ...parts])].filter((c) => c.length >= 8 && c.length <= 40).slice(0, 12);
}

/**
 * What a scan on the Label or Pack screen means for the order lines it found, and which of them move.
 * Label scan moves Stock -> Label only; Pack scan moves Label -> Pack only. Neither skips a stage.
 */
export function judge(lines: Scanned[], byTracking: boolean, step: Step): { outcome: Outcome; move: Scanned[]; repeat: Scanned[] } {
  const none = { move: [], repeat: [] };
  if (!lines.length) return { outcome: "unknown", ...none };
  const open = lines.filter((l) => OPEN.includes(l.status));
  if (!open.length) return { outcome: lines.every((l) => l.status === "Cancelled") ? "cancelled" : "closed", ...none };
  // An order number can cover several parcels: only a tracking number says which one this is.
  if (!byTracking && new Set(open.map((l) => l.awb ?? l.sub_order_id)).size > 1) return { outcome: "choose", ...none };
  const from: Stage = step === "label" ? "stock" : "label";
  const done: Stage[] = step === "label" ? ["label", "pack"] : ["pack"];
  const ready = open.filter((l) => stageOf(l) === from);
  // A Meesho parcel is never packed here: Meesho's packet scan does that.
  const move = step === "pack" ? ready.filter((l) => l.platform !== "Meesho") : ready;
  const repeat = open.filter((l) => done.includes(stageOf(l)));
  if (move.length) return { outcome: "done", move, repeat };
  if (ready.length) return { outcome: "portal", move, repeat };
  if (repeat.length) return { outcome: "already", move, repeat };
  const stage = stageOf(open[0]!);
  return { outcome: stage === "hold" ? "onhold" : stage === "new" ? "nostock" : "nolabel", ...none };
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
  ${STEP_COLUMNS}, ${markOfOrder("mark")} AS mark, ${markOfOrder("marked_at")} AS marked_at, ${IMAGE_OF_ORDER} AS image, ${UNLISTED} AS unlisted,
  (SELECT l.downloaded FROM label_downloads l WHERE l.firm = orders.firm AND l.sub_order_id = orders.sub_order_id) AS label_downloaded
  FROM orders`;

/** Open orders by stage, for the figures on the Packing tab. */
export async function stageCounts(db: D1Database) {
  const { results } = await db
    .prepare(`SELECT status, ${stepOf("stock")} AS stock, ${stepOf("label_at")} AS label_at, ${stepOf("packed_at")} AS packed_at
       FROM orders WHERE status IN ('Pending', 'Ready to Ship')`)
    .all<Steps>();
  const counts = { total: results.length, new: 0, stock: 0, label: 0, pack: 0, hold: 0 };
  for (const r of results) {
    const st = stageOf(r);
    if (st in counts) counts[st as "new"]++;
  }
  return counts;
}

export const packingSummary = async (db: D1Database) => ({ counts: await stageCounts(db) });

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

/**
 * A label scanned on the Label screen (step "label") or the Pack screen (step "pack").
 * Moves the order one stage when that is the next step; a repeat scan is logged and moves nothing.
 */
export async function scanLabel(db: D1Database, input: { code?: string; step?: string ; who?: string | null}) {
  const step: Step = input.step === "label" ? "label" : "pack";
  const { code, orders, byTracking } = await findLabel(db, input);
  const { outcome, move, repeat } = judge(orders, byTracking, step);
  const at = new Date().toISOString();
  const column = step === "label" ? "label_at" : "packed_at";
  const statements = [
    ...move.flatMap((l) => [
      db
        .prepare(`INSERT INTO order_steps (firm, sub_order_id, stock, stock_at, ${column}) VALUES (?, ?, 'in', ?, ?)
          ON CONFLICT (firm, sub_order_id) DO UPDATE SET ${column} = excluded.${column}`)
        .bind(l.firm, l.sub_order_id, at, at),
      logEvent(db, l.firm, l.sub_order_id, step === "label" ? "label" : "packed", "scan", at, input.who),
    ]),
    ...repeat.map((l) => logEvent(db, l.firm, l.sub_order_id, step === "label" ? "repeat_label" : "repeat_pack", "scan", at, input.who)),
    // A label scanned before its stock was checked goes to Needs a check on the board.
    ...(REFUSED.includes(outcome) ? orders.filter((l) => OPEN.includes(l.status)) : []).map((l) =>
      logEvent(db, l.firm, l.sub_order_id, "refused_" + step, "scan", at, input.who),
    ),
  ];
  if (statements.length) await db.batch(statements);
  for (const l of move) Object.assign(l, { [column]: at });
  for (const l of repeat) l.repeats = (l.repeats ?? 0) + 1;
  const withStage = addStages(orders);
  return {
    outcome,
    step,
    code,
    orders: withStage,
    moved: move.map((l) => ({ firm: l.firm, subOrderId: l.sub_order_id })),
    counts: await stageCounts(db),
    tally: await scanTally(db, Date.now(), input.who ?? null),
  };
}

const REFUSED: Outcome[] = ["nostock", "onhold", "nolabel"];

/** Today's scans (India time): labels done, parcels packed, and scans that were refused or repeated. */
export async function scanTally(db: D1Database, now = Date.now(), who: string | null = null) {
  const since = new Date(Math.floor((now + 330 * 60_000) / 86_400_000) * 86_400_000 - 330 * 60_000).toISOString();
  const row = await db
    .prepare(
      `SELECT SUM(event = 'label') AS label, SUM(event = 'packed') AS packed,
         SUM(event IN ('refused_label', 'repeat_label')) AS labelRefused, SUM(event IN ('refused_pack', 'repeat_pack')) AS packRefused,
         SUM(event = 'label' AND who = ?2 COLLATE NOCASE) AS myLabel, SUM(event = 'packed' AND who = ?2 COLLATE NOCASE) AS myPacked
       FROM order_events WHERE source LIKE 'scan%' AND at >= ?1`,
    )
    .bind(since, who)
    .first<Record<string, number | null>>();
  return {
    label: row?.label ?? 0, packed: row?.packed ?? 0, labelRefused: row?.labelRefused ?? 0, packRefused: row?.packRefused ?? 0,
    // The signed-in person's own scans today.
    mine: who ? { label: row?.myLabel ?? 0, packed: row?.myPacked ?? 0 } : null,
  };
}
