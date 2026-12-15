import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { missingPrices, requestedSkus, requestLookups, saveOrderPrice } from "../src/missing-prices.js";

/** Just enough of D1 over node:sqlite for these tests. */
function fakeD1(): D1Database {
  const sql = new DatabaseSync(":memory:");
  sql.exec(`CREATE TABLE orders (firm TEXT, sub_order_id TEXT, platform TEXT, sku TEXT, size TEXT, price REAL, status TEXT,
    order_date TEXT, dirty INTEGER DEFAULT 0, updated_at TEXT DEFAULT '');
    CREATE TABLE prices (firm TEXT, sku TEXT, size TEXT, price REAL, updated_at TEXT, PRIMARY KEY (firm, sku, size));
    CREATE TABLE price_lookups (firm TEXT, sku TEXT, tried_at TEXT, PRIMARY KEY (firm, sku));
    INSERT INTO orders (firm, sub_order_id, platform, sku, size, price, status) VALUES
      ('A', '1_1', 'Meesho', 'KOL-1', 'M', NULL, 'Shipped'),
      ('A', '2_1', 'Meesho', 'KOL-1', 'M', 0, 'Returned'),
      ('A', '3_1', 'Meesho', 'KOL-1', 'L', NULL, 'Shipped'),
      ('A', '4_1', 'Meesho', 'KOL-2', 'M', NULL, 'Cancelled'),
      ('A', '5_1', 'Amazon', 'AMZ-1', '', NULL, 'Returned'),
      ('A', '6_1', 'Meesho', 'KOL-3', 'M', 500, 'Shipped');`);
  const statement = (query: string, values: unknown[] = []) => ({
    bind: (...v: unknown[]) => statement(query, v),
    all: async () => ({ results: sql.prepare(query).all(...(values as never[])) }),
    run: async () => ({ meta: { changes: Number(sql.prepare(query).run(...(values as never[])).changes) } }),
  });
  return {
    prepare: (q: string) => statement(q),
    batch: async (list: { run: () => Promise<unknown> }[]) => {
      const out = [];
      for (const s of list) out.push(await s.run());
      return out;
    },
  } as unknown as D1Database;
}

describe("missing prices", () => {
  it("lists blank and 0 prices, cancelled only when asked", async () => {
    const db = fakeD1();
    expect((await missingPrices(db, false)).map((o) => o.subOrderId).sort()).toEqual(["1_1", "2_1", "3_1", "5_1"]);
    expect((await missingPrices(db, true)).length).toBe(5);
  });
  it("queues a lookup for the next sync and shows it as queued, then not found once tried", async () => {
    const db = fakeD1();
    await requestLookups(db, { items: [{ firm: "A", sku: "KOL-1" }, { firm: "A", sku: "KOL-1" }] });
    expect(await requestedSkus(db, "A", 30)).toEqual(["KOL-1"]);
    expect((await missingPrices(db, false)).find((o) => o.subOrderId === "1_1")?.lookup).toBe("queued");
    // The extension reports its search with the real time.
    await db.prepare("UPDATE price_lookups SET tried_at = '2026-12-14T05:00:00Z'").run();
    expect(await requestedSkus(db, "A", 30)).toEqual([]);
    expect((await missingPrices(db, false)).find((o) => o.subOrderId === "1_1")?.lookup).toBe("notfound");
  });
  it("a typed price fills every blank order of that SKU and size only", async () => {
    const db = fakeD1();
    await requestLookups(db, { items: [{ firm: "A", sku: "KOL-1" }] });
    expect(await saveOrderPrice(db, { platform: "Meesho", firm: "A", sku: "KOL-1", size: "M", price: "650" })).toEqual({ filled: 2 });
    expect((await missingPrices(db, false)).map((o) => o.subOrderId).sort()).toEqual(["3_1", "5_1"]);
    expect(await requestedSkus(db, "A", 30)).toEqual([]);
    expect(await saveOrderPrice(db, { platform: "Amazon", firm: "A", sku: "AMZ-1", size: "", price: 999 })).toEqual({ filled: 1 });
    await expect(saveOrderPrice(db, { platform: "Meesho", firm: "A", sku: "KOL-1", size: "L", price: "0" })).rejects.toThrow(/above 0/);
  });
});
