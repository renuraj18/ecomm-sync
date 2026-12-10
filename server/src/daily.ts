import { formatSheetDate, normalizeDate } from "./dates.js";
import { UserError } from "./errors.js";
import { MASTER_OF_ORDER } from "./sku-master.js";
import { VALUE } from "./today.js";

/**
 * The daily order page: one day's orders (placed that day, India time) grouped by
 * master SKU, with the count of orders and the quantity and value per group. Seller
 * SKUs with no master SKU are kept apart, one group per seller SKU, so nothing is
 * left out of the totals. Cancelled orders are counted apart and leave out the value.
 */

export interface DailyRow {
  platform: string;
  firm: string;
  sub_order_id: string;
  sku: string | null;
  product: string | null;
  qty: number | null;
  status: string | null;
  order_date: string | null;
  /** The day the return was raised (order_returns); a same-day return came back on the day it was placed. */
  return_date: string | null;
  /** Null when the order has no price. */
  value: number | null;
  master: string | null;
}

export interface DailyMaster {
  code: string;
  colour: string;
  name: string | null;
  variety: string | null;
}

/** One seller SKU (of one platform and firm) inside a group. */
export interface DailyLine {
  platform: string;
  firm: string;
  sku: string;
  orders: number;
  cancelled: number;
  returned: number;
}

export interface DailyGroup {
  /** The master SKU code, or null for seller SKUs that are not mapped. */
  master: string | null;
  name: string;
  variety: string;
  colour: string;
  /** Orders placed that day, less the ones returned the same day. */
  orders: number;
  cancelled: number;
  /** Placed and delivered back on the same day; already left out of orders, qty and value. */
  returned: number;
  qty: number;
  value: number;
  unpriced: number;
  skus: DailyLine[];
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const money = (n: number) => Math.round(n * 100) / 100;

/** Groups one day's order lines by master SKU; mapped groups come first, largest first. */
export function groupDaily(rows: DailyRow[], masters: DailyMaster[]) {
  const byCode = new Map(masters.map((m) => [m.code.toUpperCase(), m]));
  const groups = new Map<string, DailyGroup>();

  for (const r of rows) {
    const code = r.master ? r.master.trim().toUpperCase() : null;
    const sku = String(r.sku ?? "").trim() || "(no SKU)";
    const key = code ? `M\n${code}` : `U\n${r.platform}\n${r.firm}\n${sku.toLowerCase()}`;

    let g = groups.get(key);
    if (!g) {
      const m = code ? byCode.get(code) : undefined;
      g = {
        master: code,
        name: code ? (m?.name || code) : (r.product?.trim() || sku),
        variety: code ? (m?.variety ?? "") : "",
        colour: code ? (m?.colour ?? "") : "",
        orders: 0, cancelled: 0, returned: 0, qty: 0, value: 0, unpriced: 0, skus: [],
      };
      groups.set(key, g);
    }

    let line = g.skus.find((s) => s.platform === r.platform && s.firm === r.firm && s.sku.toLowerCase() === sku.toLowerCase());
    if (!line) {
      line = { platform: r.platform, firm: r.firm, sku, orders: 0, cancelled: 0, returned: 0 };
      g.skus.push(line);
    }

    if (r.status === "Cancelled") {
      g.cancelled++;
      line.cancelled++;
      continue;
    }
    // Returned on the day it was placed: listed, and subtracted from the day's orders.
    if (r.status === "Returned" && r.return_date && r.return_date === r.order_date) {
      g.returned++;
      line.returned++;
      continue;
    }
    g.orders++;
    line.orders++;
    g.qty += r.qty ?? 1;
    if (r.value === null || r.value === undefined) g.unpriced++;
    else g.value += r.value;
  }

  const list = [...groups.values()].map((g) => ({
    ...g,
    value: money(g.value),
    skus: g.skus.sort((a, b) => b.orders - a.orders || a.sku.localeCompare(b.sku)),
  }));
  list.sort((a, b) =>
    (a.master === null ? 1 : 0) - (b.master === null ? 1 : 0)
    || b.orders - a.orders
    || a.name.localeCompare(b.name));

  const sum = (f: (g: DailyGroup) => number) => list.reduce((n, g) => n + f(g), 0);
  return {
    groups: list,
    totals: {
      orders: sum((g) => g.orders),
      cancelled: sum((g) => g.cancelled),
      returned: sum((g) => g.returned),
      qty: sum((g) => g.qty),
      value: money(sum((g) => g.value)),
      unpriced: sum((g) => g.unpriced),
      unmapped: sum((g) => (g.master === null ? g.orders : 0)),
    },
  };
}

/** Sortable yyyymmdd key of an order_date (30-Nov-2026 → 20261130); a range is compared on these. */
const DATE_KEY = `(substr(order_date, 8, 4) || printf('%02d', (instr('JanFebMarAprMayJunJulAugSepOctNovDec', substr(order_date, 4, 3)) + 2) / 3) || substr(order_date, 1, 2))`;
const MAX_DAYS = 366;

/**
 * Orders placed on one day, or on each day from `from` to `to` (both inclusive), grouped.
 * Dates are sheet dates (30-Nov-2026) or ISO (2026-11-30). With no date, today (India time).
 */
export async function dailyOrders(db: D1Database, query: { from?: string | null; to?: string | null }, now = Date.now()) {
  const parse = (v: string | null | undefined) => {
    if (!v?.trim()) return null;
    const d = normalizeDate(v);
    if (!d) throw new UserError("That is not a date.");
    return d;
  };
  const from = parse(query.from) ?? formatSheetDate(now);
  const to = parse(query.to) ?? from;
  const key = dateKey(from);
  const last = dateKey(to);
  if (last < key) throw new UserError("The end date is before the start date.");
  if (daysBetween(key, last) + 1 > MAX_DAYS) throw new UserError(`Pick at most ${MAX_DAYS} days.`);

  const [{ results: rows }, { results: masters }] = await Promise.all([
    db
      .prepare(
        `SELECT platform, firm, sub_order_id, sku, product, qty, status, order_date, ${VALUE} AS value, ${MASTER_OF_ORDER} AS master,
           (SELECT r.date FROM order_returns r WHERE r.firm = orders.firm AND r.sub_order_id = orders.sub_order_id) AS return_date
         FROM orders WHERE ${DATE_KEY} BETWEEN ? AND ?`,
      )
      .bind(key, last)
      .all<DailyRow>(),
    db
      .prepare("SELECT m.code, m.colour, p.name, p.variety FROM sku_master m LEFT JOIN sku_product p ON p.id = m.product_id")
      .all<DailyMaster>(),
  ]);
  return { from, to, ...groupDaily(rows, masters) };
}

/** 30-Nov-2026 → "20261130". */
export function dateKey(sheetDate: string): string {
  const m = sheetDate.match(/^(\d{2})-([A-Za-z]{3})-(\d{4})$/);
  if (!m) throw new UserError("That is not a date.");
  const month = MONTHS.findIndex((x) => x.toLowerCase() === m[2]!.toLowerCase()) + 1;
  if (month < 1) throw new UserError("That is not a date.");
  return `${m[3]}${String(month).padStart(2, "0")}${m[1]}`;
}

/** Whole days from one yyyymmdd key to another. */
function daysBetween(a: string, b: string): number {
  const ms = (k: string) => Date.UTC(Number(k.slice(0, 4)), Number(k.slice(4, 6)) - 1, Number(k.slice(6, 8)));
  return Math.round((ms(b) - ms(a)) / 86_400_000);
}
