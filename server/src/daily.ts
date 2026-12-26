import { formatSheetDate, normalizeDate } from "./dates.js";
import { UserError } from "./errors.js";
import { MASTER_OF_ORDER } from "./sku-master.js";
import { IN_TRANSIT, IS_RETURN, VALUE } from "./today.js";
import { CAME_BACK, CAME_BACK_ONLY } from "./reports.js";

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
  /** 1 when the order was returned, on any day. */
  is_return?: number | null;
  /** Courier and customer return charges on the order. */
  charges?: number | null;
}

export interface DailyMaster {
  code: string;
  colour: string;
  name: string | null;
  variety: string | null;
}

/** The money side of a group or a seller SKU, over the orders counted (not cancelled, not returned the same day). */
export interface Money {
  /** Pieces counted. */
  qty: number;
  value: number;
  /** Value of the counted orders that were returned later. */
  returnedValue: number;
  /** Return charges on the order lines, same-day returns included. */
  charges: number;
  /** Value less returned value and return charges. */
  money: number;
  /** Value per piece; null with no pieces. */
  perPiece: number | null;
}

/** One seller SKU (of one platform and firm) inside a group. */
export interface DailyLine extends Money {
  platform: string;
  firm: string;
  sku: string;
  orders: number;
  cancelled: number;
  returned: number;
  /** Pieces of this SKU that came back as returns in the period, to add back to stock. */
  cameBack: number;
  /** Pieces sent out as exchanges raised in the period. */
  exchanged: number;
  /** Pieces ordered (not cancelled) and sent as exchanges, less pieces that came back: what left stock. Below 0 when more came back. */
  netQty: number;
}

export interface DailyGroup extends Money {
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
  /** Pieces that came back as returns in the period (any order day). */
  cameBack: number;
  /** Pieces sent out as exchanges raised in the period. */
  exchanged: number;
  /** Pieces ordered (not cancelled) and sent as exchanges, less pieces that came back: what left stock. Below 0 when more came back. */
  netQty: number;
  unpriced: number;
  skus: DailyLine[];
}
type Raw = { qty: number; value: number; returnedValue: number; charges: number };
const RAW = (): Raw => ({ qty: 0, value: 0, returnedValue: 0, charges: 0 });

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const money = (n: number) => Math.round(n * 100) / 100;

/** Raw figures settled into money: the value less returns and return charges, and the value per piece. */
function settle(a: Raw): Money {
  return {
    qty: a.qty,
    value: money(a.value),
    returnedValue: money(a.returnedValue),
    charges: money(a.charges),
    money: money(a.value - a.returnedValue - a.charges),
    perPiece: a.qty ? money(a.value / a.qty) : null,
  };
}

/** Groups one day's order lines by master SKU; mapped groups come first, largest first. */
export function groupDaily(rows: DailyRow[], masters: DailyMaster[], back: CameBackRow[] = [], exchanges: ExchangeRow[] = []) {
  const byCode = new Map(masters.map((m) => [m.code.toUpperCase(), m]));
  const groups = new Map<string, DailyGroup>();
  const rawOf = new Map<object, Raw>();

  const place = (r: { master?: string | null; sku: string | null; product: string | null; platform: string; firm: string }) => {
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
        orders: 0, cancelled: 0, returned: 0, cameBack: 0, exchanged: 0, netQty: 0, unpriced: 0, skus: [],
        ...settle(RAW()),
      };
      groups.set(key, g);
      rawOf.set(g, RAW());
    }

    let line = g.skus.find((s) => s.platform === r.platform && s.firm === r.firm && s.sku.toLowerCase() === sku.toLowerCase());
    if (!line) {
      line = { platform: r.platform, firm: r.firm, sku, orders: 0, cancelled: 0, returned: 0, cameBack: 0, exchanged: 0, netQty: 0, ...settle(RAW()) };
      g.skus.push(line);
      rawOf.set(line, RAW());
    }
    return { g, line };
  };

  for (const r of back) {
    const { g, line } = place(r);
    const pieces = r.qty ?? 1;
    g.cameBack += pieces;
    line.cameBack += pieces;
    g.netQty -= pieces;
    line.netQty -= pieces;
  }

  for (const r of exchanges) {
    const { g, line } = place(r);
    g.exchanged += r.qty;
    line.exchanged += r.qty;
    g.netQty += r.qty;
    line.netQty += r.qty;
  }

  for (const r of rows) {
    const { g, line } = place(r);

    // Raw figures are kept on the group and line until the end, then settled.
    const gRaw = rawOf.get(g)!, lRaw = rawOf.get(line)!;
    if (r.status === "Cancelled") {
      g.cancelled++;
      line.cancelled++;
      continue;
    }
    // A same-day return counts here too: it is taken off again when it comes back.
    const pieces = r.qty ?? 1;
    g.netQty += pieces;
    line.netQty += pieces;
    // Return charges are costs whether the order was returned on its day or later.
    const charge = r.charges ?? 0;
    gRaw.charges += charge;
    lRaw.charges += charge;
    // Returned on the day it was placed: listed, and subtracted from the day's orders.
    if (r.status === "Returned" && r.return_date && r.return_date === r.order_date) {
      g.returned++;
      line.returned++;
      continue;
    }
    g.orders++;
    line.orders++;
    const value = r.value ?? 0;
    gRaw.qty += pieces;
    lRaw.qty += pieces;
    if (r.value === null || r.value === undefined) g.unpriced++;
    else {
      gRaw.value += value;
      lRaw.value += value;
    }
    if (r.is_return) {
      gRaw.returnedValue += value;
      lRaw.returnedValue += value;
    }
  }

  const list = [...groups.values()].map((g) => {
    const gRaw = rawOf.get(g)!;
    return {
      ...g,
      ...settle(gRaw),
      skus: g.skus
        .map((s) => ({ ...s, ...settle(rawOf.get(s)!) }))
        .sort((a, b) => b.orders - a.orders || b.cameBack - a.cameBack || a.sku.localeCompare(b.sku)),
    };
  });
  list.sort((a, b) =>
    (a.master === null ? 1 : 0) - (b.master === null ? 1 : 0)
    || b.orders - a.orders
    || b.cameBack - a.cameBack
    || a.name.localeCompare(b.name));

  const sum = (f: (g: DailyGroup) => number) => list.reduce((n, g) => n + f(g), 0);
  return {
    groups: list,
    totals: {
      orders: sum((g) => g.orders),
      cancelled: sum((g) => g.cancelled),
      returned: sum((g) => g.returned),
      cameBack: sum((g) => g.cameBack),
      exchanged: sum((g) => g.exchanged),
      netQty: sum((g) => g.netQty),
      qty: sum((g) => g.qty),
      value: money(sum((g) => g.value)),
      returnedValue: money(sum((g) => g.returnedValue)),
      charges: money(sum((g) => g.charges)),
      money: money(sum((g) => g.money)),
      unpriced: sum((g) => g.unpriced),
      unmapped: sum((g) => (g.master === null ? g.orders : 0)),
    },
  };
}

/** Sortable yyyymmdd key of an order_date (30-Nov-2026 → 20261130); a range is compared on these. */
const keyOf = (col: string) => `(substr(${col}, 8, 4) || printf('%02d', (instr('JanFebMarAprMayJunJulAugSepOctNovDec', substr(${col}, 4, 3)) + 2) / 3) || substr(${col}, 1, 2))`;
const DATE_KEY = keyOf("order_date");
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

  const [{ results: rows }, { results: masters }, { results: coming }, { results: back }, { results: exchanges }] = await Promise.all([
    db
      .prepare(
        `SELECT platform, firm, sub_order_id, sku, product, qty, status, order_date, ${VALUE} AS value, ${MASTER_OF_ORDER} AS master,
           (${IS_RETURN}) AS is_return, COALESCE(courier_return_charge, 0) + COALESCE(customer_return_charge, 0) AS charges,
           (SELECT r.date FROM order_returns r WHERE r.firm = orders.firm AND r.sub_order_id = orders.sub_order_id) AS return_date
         FROM orders WHERE ${DATE_KEY} BETWEEN ? AND ?`,
      )
      .bind(key, last)
      .all<DailyRow>(),
    db
      .prepare("SELECT m.code, m.colour, p.name, p.variety FROM sku_master m LEFT JOIN sku_product p ON p.id = m.product_id")
      .all<DailyMaster>(),
    // Returns still on their way back, by the day the site expects them: only those expected within the period.
    db
      .prepare(
        `SELECT e.date, o.return_type FROM order_expected e
         JOIN orders o ON o.firm = e.firm AND o.sub_order_id = e.sub_order_id
         WHERE ${IN_TRANSIT} AND ${keyOf("e.date")} BETWEEN ? AND ?`,
      )
      .bind(key, last)
      .all<ComingRow>(),
    cameBackRows(db, key, last),
    db
      .prepare(
        `SELECT platform, orders.firm, sku, product, x.qty, ${MASTER_OF_ORDER} AS master FROM order_exchanges x
         JOIN orders ON orders.firm = x.firm AND orders.sub_order_id = x.sub_order_id
         WHERE x.cancelled = 0 AND ${keyOf("x.date")} BETWEEN ? AND ?`,
      )
      .bind(key, last)
      .all<ExchangeRow>(),
  ]);
  return { from, to, ...groupDaily(rows, masters, back, exchanges), comingBack: comingBackDays(coming, from, to), cameBack: cameBackList(back) };
}

/** Returns that came back between two date keys (yyyymmdd), by the day the site says they reached the seller. */
export function cameBackRows(db: D1Database, key: string, last: string) {
  return db
    .prepare(
      `SELECT platform, firm, sku, product, size, qty, ${MASTER_OF_ORDER} AS master, return_type,
         CASE WHEN courier_return_charge IS NULL AND customer_return_charge IS NULL THEN NULL
           ELSE COALESCE(courier_return_charge, 0) + COALESCE(customer_return_charge, 0) END AS charge
       FROM orders WHERE status IS NOT 'Cancelled' AND ${CAME_BACK_ONLY} AND ${keyOf(CAME_BACK)} BETWEEN ? AND ?`,
    )
    .bind(key, last)
    .all<CameBackRow>();
}

/** The admin Returns tab's "Came back" box: one day's returns (today, India time, when none is given). */
export async function cameBackDay(db: D1Database, day: string | null, now = Date.now()) {
  const d = day?.trim() ? normalizeDate(day) : formatSheetDate(now);
  if (!d) throw new UserError("That is not a date.");
  const { results } = await cameBackRows(db, dateKey(d), dateKey(d));
  return { date: d, ...cameBackList(results) };
}

/** A piece sent out in exchange for one the customer returns. */
export interface ExchangeRow {
  platform: string;
  firm: string;
  sku: string | null;
  product: string | null;
  qty: number;
  master: string | null;
}

export interface CameBackRow {
  platform: string;
  firm: string;
  sku: string | null;
  product: string | null;
  size: string | null;
  qty?: number | null;
  master?: string | null;
  return_type: string | null;
  /** Return charge on the line; null when the site gave none. */
  charge: number | null;
}

/** Returns that came back: customer returns first, then courier, then the rest; each kind by SKU. */
export function cameBackList(rows: CameBackRow[]) {
  const kind = (t: string | null): "customer" | "rto" | "other" => (t?.startsWith("Customer return") ? "customer" : t?.startsWith("Courier return") ? "rto" : "other");
  const order = { customer: 0, rto: 1, other: 2 } as const;
  const items = rows
    .map((r) => {
      const k = kind(r.return_type);
      const reason = k === "customer" ? r.return_type!.replace(/^Customer return\s*\(?/, "").replace(/\)$/, "") || null : null;
      return { kind: k, platform: r.platform, firm: r.firm, sku: r.sku, product: r.product, size: r.size, reason, charge: r.charge };
    })
    .sort((a, b) => order[a.kind] - order[b.kind] || (a.sku ?? "").localeCompare(b.sku ?? ""));
  const count = (k: string) => items.filter((i) => i.kind === k).length;
  return {
    items,
    customer: count("customer"),
    rto: count("rto"),
    other: count("other"),
    charges: Math.round(items.reduce((n, i) => n + (i.charge ?? 0), 0)),
  };
}

export interface ComingRow {
  date: string;
  return_type: string | null;
}

export interface ComingDay {
  date: string;
  short: string;
  customer: number;
  rto: number;
  other: number;
  total: number;
}

/** Every day from `from` to `to` (sheet dates), with the returns expected back that day, split by who sent them back. */
export function comingBackDays(rows: ComingRow[], from: string, to: string): ComingDay[] {
  const byDay = new Map<string, { customer: number; rto: number; other: number }>();
  for (const r of rows) {
    const c = byDay.get(r.date) ?? { customer: 0, rto: 0, other: 0 };
    if (r.return_type?.startsWith("Customer return")) c.customer++;
    else if (r.return_type?.startsWith("Courier return")) c.rto++;
    else c.other++;
    byDay.set(r.date, c);
  }
  return sheetDays(dateKey(from), dateKey(to)).map((date) => {
    const c = byDay.get(date) ?? { customer: 0, rto: 0, other: 0 };
    return { date, short: date.slice(0, 6).replace("-", " "), ...c, total: c.customer + c.rto + c.other };
  });
}

/** Each calendar day from one yyyymmdd key to another, as a sheet date. */
function sheetDays(first: string, last: string): string[] {
  const IST_MS = 330 * 60 * 1000;
  const start = Date.UTC(Number(first.slice(0, 4)), Number(first.slice(4, 6)) - 1, Number(first.slice(6, 8)));
  const out: string[] = [];
  for (let i = 0; i <= daysBetween(first, last); i++) out.push(formatSheetDate(start + i * 86_400_000 - IST_MS));
  return out;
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
