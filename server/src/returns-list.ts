/**
 * The Returns tab's list: every return and claim, one row each, with who sent it back
 * (customer or courier), its stage, price, return charge and the dates it was raised,
 * is expected back and came back.
 */
import { IMAGE_OF_ORDER } from "./images.js";
import { formatSheetDate } from "./dates.js";
import { MASTER_OF_ORDER } from "./sku-master.js";
import { dayNumber, IS_RETURN, VALUE } from "./today.js";

/** A return with no expected date counts as late this many days after it was raised. */
export const LATE_AFTER_DAYS = 20;
/** The most rows the tab shows; newest first. */
const MAX_ROWS = 3000;

const IS_CLAIM = "(status LIKE 'Claim%' OR claim_status IS NOT NULL OR claim_raised = 'Yes')";

export type ReturnKind = "customer" | "rto" | "other";
export type ReturnStage = "coming" | "back" | "lost";

export interface ReturnRow {
  platform: string;
  firm: string;
  sub_order_id: string;
  sku: string | null;
  product: string | null;
  size: string | null;
  qty: number | null;
  status: string | null;
  return_type: string | null;
  value: number | null;
  courier_return_charge: number | null;
  customer_return_charge: number | null;
  courier: string | null;
  awb: string | null;
  image: string | null;
  master: string | null;
  claim_status: string | null;
  raised_date: string | null;
  expected_date: string | null;
  received_date: string | null;
  received_at: string | null;
  received_by: string | null;
  note: string | null;
  tags: string | null;
  note_by: string | null;
}

// Amazon's return reason codes, in words.
const AMAZON_REASONS: Record<string, string> = {
  "AMZ-PG-APP-STYLE": "Didn't like the style",
  "AMZ-PG-BAD-DESC": "Not as described",
  "CR-QUALITY_UNACCEPTABLE": "Quality not good",
  "CR-MISSING_PARTS": "Parts missing",
  "CR-SWITCHEROO": "Different item sent back",
  "CR-UNWANTED_ITEM": "Doesn't want it anymore",
  "CR-DAMAGED_BY_CARRIER": "Damaged in transit",
  "CR-DEFECTIVE": "Defective",
  "NOT_AS_PHOTO": "Not as in the photo",
  "DID_NOT_LIKE_COLOR": "Didn't like the colour",
  "POOR_FIT": "Poor fit",
  "TOO_SMALL": "Too small",
  "TOO_LARGE": "Too large",
};

export function kindOf(returnType: string | null): ReturnKind {
  if (returnType?.startsWith("Customer return")) return "customer";
  if (returnType?.startsWith("Courier return")) return "rto";
  return "other";
}

/** The customer's reason in a few words: Amazon codes in words, Meesho's "(different color / size)" detail dropped. */
export function reasonOf(returnType: string | null): string | null {
  const kind = kindOf(returnType);
  if (kind === "rto") return "Not delivered";
  if (kind !== "customer") return null;
  const m = /^Customer return\s*\((.*)\)$/.exec(returnType!.trim());
  if (!m) return null;
  const reasons = m[1]!.split(/\s*,\s*/).map((r) => AMAZON_REASONS[r.trim()] ?? r.trim().replace(/\s*\([^)]*\)?$/, ""));
  return [...new Set(reasons.filter(Boolean))].join(", ") || null;
}

export function stageOf(status: string | null): ReturnStage {
  if (status === "Returned") return "back";
  if (status === "Return lost" || status?.startsWith("Claim")) return "lost";
  return "coming";
}

/** Days late for a return still on its way: past the expected day, or long after it was raised when no day is known. */
export function lateDays(r: Pick<ReturnRow, "status" | "expected_date" | "raised_date">, today: string): number | null {
  if (stageOf(r.status) !== "coming") return null;
  const now = dayNumber(today);
  if (now === null) return null;
  const expected = dayNumber(r.expected_date);
  if (expected !== null) return now > expected ? now - expected : null;
  const raised = dayNumber(r.raised_date);
  return raised !== null && now - raised > LATE_AFTER_DAYS ? now - raised : null;
}

export function shapeReturn(r: ReturnRow, today: string) {
  const charge = r.courier_return_charge === null && r.customer_return_charge === null
    ? null
    : (r.courier_return_charge ?? 0) + (r.customer_return_charge ?? 0);
  const { courier_return_charge, customer_return_charge, tags, ...rest } = r;
  let quick: string[] = [];
  try { quick = tags ? (JSON.parse(tags) as string[]) : []; } catch { quick = []; }
  return {
    ...rest,
    tags: quick,
    kind: kindOf(r.return_type),
    reason: reasonOf(r.return_type),
    stage: stageOf(r.status),
    late: lateDays(r, today),
    charge,
  };
}

export async function returnsList(db: D1Database, now = Date.now()) {
  const today = formatSheetDate(now);
  const { results } = await db
    .prepare(
      `SELECT platform, orders.firm AS firm, orders.sub_order_id AS sub_order_id, sku, product, size, qty, status, return_type, ${VALUE} AS value,
         courier_return_charge, customer_return_charge, courier, awb, claim_status,
         ${IMAGE_OF_ORDER} AS image, ${MASTER_OF_ORDER} AS master,
         r.date AS raised_date, e.date AS expected_date, rc.date AS received_date,
         k.received_at, k.received_by, k.note, k.tags, k.note_by
       FROM orders
         LEFT JOIN order_returns r ON r.firm = orders.firm AND r.sub_order_id = orders.sub_order_id
         LEFT JOIN order_expected e ON e.firm = orders.firm AND e.sub_order_id = orders.sub_order_id
         LEFT JOIN order_received rc ON rc.firm = orders.firm AND rc.sub_order_id = orders.sub_order_id
         LEFT JOIN return_checks k ON k.firm = orders.firm AND k.sub_order_id = orders.sub_order_id
       WHERE (${IS_RETURN} OR ${IS_CLAIM}) AND status IS NOT 'Cancelled'
       ORDER BY orders.updated_at DESC LIMIT ${MAX_ROWS}`,
    )
    .all<ReturnRow>();
  const rows = results.map((r) => shapeReturn(r, today));
  // Newest raised first; returns with no raised day go last.
  const day = (d: string | null) => dayNumber(d) ?? -1;
  rows.sort((a, b) => day(b.raised_date) - day(a.raised_date) || a.sub_order_id.localeCompare(b.sub_order_id));
  return { date: today, lateAfterDays: LATE_AFTER_DAYS, returns: rows };
}
