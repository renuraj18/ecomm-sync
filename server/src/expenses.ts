import { listFirms } from "./config.js";
import { UserError } from "./errors.js";

/**
 * Costs of running the business that are not part of an order: rent, salaries,
 * bills. A month's amount counts by the day, so any dates take their share of
 * it. A one-day cost counts whole on its day. One with no firm is shared
 * equally by the active firms.
 */

const DAY = 86_400_000;
const TYPES = ["rent", "salary", "electricity", "other"] as const;
const HOWS = ["monthly", "month", "day"] as const;
const MAX_AMOUNT = 10_000_000;

export interface Expense {
  id: number;
  type: (typeof TYPES)[number];
  name: string;
  amount: number;
  how: (typeof HOWS)[number];
  /** YYYY-MM; null for a one-day cost. */
  from: string | null;
  /** Last month of a monthly cost; null while it keeps going. */
  until: string | null;
  /** YYYY-MM-DD of a one-day cost. */
  day: string | null;
  firm: string | null;
}

const monthOf = (day: number) => new Date(day * DAY).toISOString().slice(0, 7);
const daysIn = (month: string) => new Date(Date.UTC(+month.slice(0, 4), +month.slice(5), 0)).getUTCDate();
const monthBefore = (month: string) => monthOf(Date.parse(`${month}-01`) / DAY - 1);
const round = (n: number) => Math.round(n * 100) / 100;

/** How much of a cost falls in the days from..to (day numbers). */
export function expenseIn(e: Expense, from: number, to: number): number {
  if (e.how === "day") {
    const day = Date.parse(e.day!) / DAY;
    return day >= from && day <= to ? e.amount : 0;
  }
  const last = e.how === "month" ? e.from : e.until;
  let total = 0;
  for (let d = from; d <= to; d++) {
    const month = monthOf(d);
    if (month >= e.from! && (!last || month <= last)) total += e.amount / daysIn(month);
  }
  return total;
}

/** Each cost with what every firm carries of it in these days; for one firm, only the costs it carries. */
export function expensesReport(list: Expense[], firms: { name: string; active: boolean }[], from: number, to: number, only: string | null) {
  const active = firms.filter((f) => f.active).map((f) => f.name);
  return list.flatMap((e) => {
    const payers = e.firm ? [e.firm] : active;
    if (only && !payers.includes(only)) return [];
    const each = expenseIn(e, from, to) / payers.length;
    return [{ ...e, shares: payers.filter((f) => !only || f === only).map((firm) => ({ firm, amount: round(each) })) }];
  });
}

export async function listExpenses(db: D1Database): Promise<Expense[]> {
  const { results } = await db
    .prepare(
      `SELECT id, type, name, amount, how, from_month AS "from", until_month AS until, day, firm FROM expenses
       ORDER BY CASE type WHEN 'rent' THEN 0 WHEN 'salary' THEN 1 WHEN 'electricity' THEN 2 ELSE 3 END, LOWER(name), COALESCE(from_month, day), id`,
    )
    .all<Expense>();
  return results;
}

const isMonth = (v: unknown): v is string => typeof v === "string" && /^20\d{2}-(0[1-9]|1[0-2])$/.test(v);
const isDay = (v: unknown): v is string =>
  typeof v === "string" && /^20\d{2}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;

/** Adds a cost, or changes the one with this id. `split` keeps the old values up to the month before it. */
export async function saveExpense(db: D1Database, input: unknown): Promise<{ ok: true }> {
  const sent = (input ?? {}) as Record<string, unknown>;
  const type = TYPES.find((t) => t === sent.type);
  const how = HOWS.find((h) => h === sent.how);
  if (!type || !how) throw new UserError("Pick what the expense is and how often it is paid.");
  const name = typeof sent.name === "string" ? sent.name.trim() : "";
  if (name.length > 80) throw new UserError("The name can have at most 80 letters.");
  if (type === "other" && !name) throw new UserError("Type what the expense is for.");
  const amount = typeof sent.amount === "number" ? round(sent.amount) : NaN;
  if (!(amount > 0 && amount <= MAX_AMOUNT)) throw new UserError("Type an amount above 0, up to 1 crore.");
  const from = how === "day" ? null : sent.from;
  const day = how === "day" ? sent.day : null;
  const until = how === "monthly" ? sent.until || null : null;
  if (from !== null && !isMonth(from)) throw new UserError("Pick a month.");
  if (day !== null && !isDay(day)) throw new UserError("Pick the date it was paid.");
  if (until !== null && (!isMonth(until) || until < from!)) throw new UserError("The last month must not be before the first one.");
  const firm = sent.firm || null;
  if (firm !== null && !(await listFirms(db)).some((f) => f.name === firm)) throw new UserError("Pick which firm pays it.");

  const at = new Date().toISOString();
  const insert = (first: string | null) =>
    db.prepare("INSERT INTO expenses (type, name, amount, how, from_month, until_month, day, firm, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(type, name, amount, how, first, until, day, firm, at);
  if (sent.id === undefined || sent.id === null) {
    await insert(from).run();
    return { ok: true };
  }

  const old = (await listExpenses(db)).find((e) => e.id === sent.id);
  if (!old) throw new UserError("This expense was removed. Reload the page.");
  if (sent.split) {
    const split = sent.split;
    if (!isMonth(split) || old.how !== "monthly" || how !== "monthly" || split <= old.from! || (old.until && split > old.until) || (until && split > until)) {
      throw new UserError("Pick a month between the first and the last one for the new amount.");
    }
    await db.batch([
      db.prepare("UPDATE expenses SET until_month = ?, updated_at = ? WHERE id = ?").bind(monthBefore(split), at, old.id),
      insert(split),
    ]);
    return { ok: true };
  }
  await db
    .prepare("UPDATE expenses SET type = ?, name = ?, amount = ?, how = ?, from_month = ?, until_month = ?, day = ?, firm = ?, updated_at = ? WHERE id = ?")
    .bind(type, name, amount, how, from, until, day, firm, at, old.id)
    .run();
  return { ok: true };
}

export async function deleteExpense(db: D1Database, input: unknown): Promise<{ ok: true }> {
  const id = (input as { id?: unknown } | null)?.id;
  if (typeof id !== "number") throw new UserError("Pick an expense to remove.");
  await db.prepare("DELETE FROM expenses WHERE id = ?").bind(id).run();
  return { ok: true };
}
