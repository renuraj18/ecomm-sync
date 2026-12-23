import { indiaToday } from "./market-facts.js";

/**
 * What Meesho pays for each order. Its payment lists give the amount already while an order is on
 * its way, so most orders have one long before the money comes. Only shipped and delivered orders
 * are kept: what a return costs is read from the returns list.
 */

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const num = (v: unknown): number => (Number.isFinite(Number(v)) ? Number(v) : 0);

/** Meesho lists past payouts of the last 30 days. */
const PAST_DAYS = 30;

export interface OrderPayments {
  state: "pending" | "paid";
  /** A payout day, or null for orders with none yet. */
  day: string | null;
  /** The whole list, not one screen of it. */
  whole: boolean;
  orders: { id: string; amount: number }[];
}

/** From the list the extension puts together, or one screen of it that somebody opened. */
export function readOrderPayments(apiUrl: string, pageUrl: string, body: unknown): OrderPayments | null {
  if (!apiUrl.split("?")[0]!.endsWith("/api/payouts/payments/all-ui-data") || !pageUrl.startsWith("https://supplier.meesho.com/")) return null;
  const root = obj(body);
  const whole = Array.isArray(root.orderPayments);
  const rows = whole ? root.orderPayments : obj(root.supplier_payout_response).payoutUIList;
  if (!Array.isArray(rows)) return null;
  const page = pageUrl.match(/\/payment-details\/([23])\/([\w-]+)/);
  const day = String(whole ? root.day : page?.[2] ?? obj(rows[0]).paymentDate ?? "");
  return {
    state: (whole ? root.status === "paid" : page?.[1] === "2") ? "paid" : "pending",
    day: /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null,
    whole,
    orders: rows.map(obj).flatMap((r) => {
      // Claims are counted on their own, from the claims list.
      const amount = Math.round((num(r.netAmount) - num(r.claim) - num(r.compensation)) * 100) / 100;
      return typeof r.subOrderNum === "string" && /^(Shipped|Delivered)$/.test(String(r.liveOrderStatus)) && amount > 0 ? [{ id: r.subOrderNum, amount }] : [];
    }),
  };
}

/** Saves them as of `at`. An older reading never replaces a newer one, nor a coming amount a paid one. */
export async function saveOrderPayments(db: D1Database, firm: string, read: OrderPayments | null, at: string): Promise<void> {
  if (!read) return;
  const save = db.prepare(
    `INSERT INTO order_payments (firm, sub_order_id, amount, state, pay_date, at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (firm, sub_order_id) DO UPDATE SET amount = excluded.amount, state = excluded.state, pay_date = excluded.pay_date, at = excluded.at
     WHERE CASE WHEN excluded.state = order_payments.state THEN excluded.at >= order_payments.at ELSE excluded.state = 'paid' END`,
  );
  const statements = read.orders.map((o) => save.bind(firm, o.id, o.amount, read.state, read.day, at));
  if (read.whole && read.state === "paid" && read.day) {
    // Last, so a day counts as read only once its orders are saved.
    statements.push(db.prepare("INSERT OR REPLACE INTO payment_days_read (firm, day, at) VALUES (?, ?, ?)").bind(firm, read.day, at));
  }
  for (let i = 0; i < statements.length; i += 50) await db.batch(statements.slice(i, i + 50));
}

/** The lists a full sync reads: orders with no payout day, every coming payout, and past ones not read yet. */
export async function paymentLists(db: D1Database, firm: string, now = Date.now()): Promise<{ day: string; status: "pending" | "paid" }[]> {
  const today = indiaToday(now);
  const { results } = await db.prepare(
    `SELECT key AS day, json_extract(data, '$.state') AS state FROM market_facts
     WHERE firm = ?1 AND platform = 'meesho' AND kind = 'pay-day' AND key >= ?2
       AND key NOT IN (SELECT day FROM payment_days_read WHERE firm = ?1)
     ORDER BY key DESC`,
  ).bind(firm, indiaToday(now - PAST_DAYS * 86_400_000)).all<{ day: string; state: string }>();
  return [
    { day: "unscheduled", status: "pending" },
    ...results.filter((r) => r.state === "upcoming" && r.day >= today).map((r) => ({ day: r.day, status: "pending" as const })),
    ...results.filter((r) => r.state === "paid").map((r) => ({ day: r.day, status: "paid" as const })),
  ];
}
