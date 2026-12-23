import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { deleteExpense, expenseIn, expensesReport, listExpenses, saveExpense, type Expense } from "../src/expenses.js";

/** Just enough of D1 over node:sqlite for these tests. */
function fakeD1(): D1Database {
  const sql = new DatabaseSync(":memory:");
  sql.exec("CREATE TABLE firms (name TEXT, sheet_tab TEXT, store_id TEXT, flipkart_account TEXT, amazon_account TEXT, active INTEGER)");
  sql.exec("INSERT INTO firms (name, sheet_tab, active) VALUES ('One', 'One', 1), ('Two', 'Two', 1)");
  sql.exec(readFileSync(new URL("../migrations/0035_expenses.sql", import.meta.url), "utf8"));
  const statement = (query: string, values: unknown[] = []) => ({
    bind: (...v: unknown[]) => statement(query, v),
    all: async () => ({ results: sql.prepare(query).all(...(values as never[])) }),
    run: async () => { sql.prepare(query).run(...(values as never[])); },
  });
  return {
    prepare: (q: string) => statement(q),
    batch: async (list: { run: () => Promise<unknown> }[]) => { for (const s of list) await s.run(); },
  } as unknown as D1Database;
}

const day = (iso: string) => Date.parse(iso) / 86_400_000;
const rent: Expense = { id: 1, type: "rent", name: "", amount: 6200, how: "monthly", from: "2026-12", until: null, day: null, firm: null };
const firms = [{ name: "One", active: true }, { name: "Two", active: true }, { name: "Old", active: false }];

describe("expenses", () => {
  it("counts a monthly cost by the day, from its first month to its last", () => {
    expect(expenseIn(rent, day("2026-12-01"), day("2026-12-10"))).toBeCloseTo(2000);
    expect(expenseIn(rent, day("2026-11-01"), day("2026-11-30"))).toBe(0);
    expect(expenseIn(rent, day("2026-11-21"), day("2027-01-31"))).toBeCloseTo(12400);
    expect(expenseIn({ ...rent, until: "2026-12" }, day("2026-12-31"), day("2027-01-31"))).toBeCloseTo(200);
    expect(expenseIn({ ...rent, how: "month" }, day("2026-12-31"), day("2027-01-31"))).toBeCloseTo(200);
  });

  it("counts a one-day cost whole on its day", () => {
    const repair: Expense = { ...rent, how: "day", from: null, day: "2026-12-10" };
    expect(expenseIn(repair, day("2026-12-10"), day("2026-12-10"))).toBe(6200);
    expect(expenseIn(repair, day("2026-12-11"), day("2026-12-31"))).toBe(0);
  });

  it("shares a cost with no firm equally between the active firms", () => {
    const range = [day("2026-12-01"), day("2026-12-31")] as const;
    expect(expensesReport([rent], firms, ...range, null)[0]!.shares).toEqual([{ firm: "One", amount: 3100 }, { firm: "Two", amount: 3100 }]);
    expect(expensesReport([rent], firms, ...range, "Two")[0]!.shares).toEqual([{ firm: "Two", amount: 3100 }]);
    expect(expensesReport([{ ...rent, firm: "One" }], firms, ...range, "Two")).toEqual([]);
  });

  it("saves, changes and removes", async () => {
    const db = fakeD1();
    await saveExpense(db, { type: "salary", name: " Helper ", amount: 15000, how: "monthly", from: "2026-11", firm: "One" });
    const [saved] = await listExpenses(db);
    expect(saved).toMatchObject({ type: "salary", name: "Helper", amount: 15000, from: "2026-11", until: null, day: null, firm: "One" });
    await saveExpense(db, { ...saved, amount: 14000 });
    expect(await listExpenses(db)).toMatchObject([{ amount: 14000 }]);
    await deleteExpense(db, { id: saved!.id });
    expect(await listExpenses(db)).toEqual([]);
    await expect(saveExpense(db, saved)).rejects.toThrow("removed");
  });

  it("keeps the old amount for the months before a raise", async () => {
    const db = fakeD1();
    await saveExpense(db, { ...rent, id: undefined, from: "2026-11" });
    const [old] = await listExpenses(db);
    await expect(saveExpense(db, { ...old, amount: 7000, split: "2026-11" })).rejects.toThrow("between");
    await saveExpense(db, { ...old, amount: 7000, split: "2027-01" });
    expect(await listExpenses(db)).toMatchObject([{ amount: 6200, from: "2026-11", until: "2026-12" }, { amount: 7000, from: "2027-01", until: null }]);
  });

  it("refuses what can't be right", async () => {
    const db = fakeD1();
    const ok = { type: "other", name: "Internet", amount: 900, how: "monthly", from: "2026-12" };
    for (const bad of [{ type: "x" }, { name: " " }, { amount: 0 }, { amount: "900" }, { from: "2026-13" }, { until: "2026-11" }, { how: "day", day: "2026-02-30" }, { firm: "Nobody" }]) {
      await expect(saveExpense(db, { ...ok, ...bad })).rejects.toThrow();
    }
    expect(await listExpenses(db)).toEqual([]);
  });
});
