import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { dailyOrders } from "../src/daily.js";
import { applyPatches } from "../src/db.js";
import { extract } from "../src/extract.js";

/** Just enough of D1 over node:sqlite, with the real tables. */
function fakeD1() {
  const sql = new DatabaseSync(":memory:");
  sql.exec(`CREATE TABLE orders (firm TEXT NOT NULL, sub_order_id TEXT NOT NULL, sku TEXT, product TEXT, size TEXT, qty INTEGER, price REAL,
    order_date TEXT, dispatch_date TEXT, status TEXT, status_rank INTEGER NOT NULL DEFAULT 0, courier TEXT, awb TEXT, ad_order INTEGER NOT NULL DEFAULT 0,
    breaching INTEGER NOT NULL DEFAULT 0, delivery_status TEXT, return_type TEXT, courier_return_charge REAL, customer_return_charge REAL,
    claim_raised TEXT, claim_status TEXT, dirty INTEGER NOT NULL DEFAULT 1, sheet_notes TEXT, updated_at TEXT NOT NULL, synced_at TEXT, claim_date TEXT,
    platform TEXT NOT NULL DEFAULT 'Meesho', cancelled_at TEXT, shipped_at TEXT, PRIMARY KEY (firm, sub_order_id));
    CREATE TABLE order_times (firm TEXT, sub_order_id TEXT, time TEXT, PRIMARY KEY (firm, sub_order_id));
    CREATE TABLE order_images (firm TEXT, sub_order_id TEXT, url TEXT, PRIMARY KEY (firm, sub_order_id));
    CREATE TABLE order_returns (firm TEXT, sub_order_id TEXT, date TEXT, seen_at TEXT, PRIMARY KEY (firm, sub_order_id));
    CREATE TABLE order_expected (firm TEXT, sub_order_id TEXT, date TEXT, PRIMARY KEY (firm, sub_order_id));
    CREATE TABLE order_received (firm TEXT, sub_order_id TEXT, date TEXT, PRIMARY KEY (firm, sub_order_id));
    CREATE TABLE order_codes (firm TEXT, code TEXT, sub_order_id TEXT, PRIMARY KEY (firm, code));
    CREATE TABLE sku_map (platform TEXT, firm TEXT, sku TEXT, master_code TEXT);
    CREATE TABLE sku_master (code TEXT, product_id INTEGER, colour TEXT);
    CREATE TABLE sku_product (id INTEGER, name TEXT, variety TEXT);`);
  sql.exec(readFileSync(new URL("../migrations/0038_order_exchanges.sql", import.meta.url), "utf8"));
  // D1 takes ?10-style and plain ? in one query, as SQLite does: positions carry on from the last one.
  const statement = (query: string, values: unknown[] = []) => ({
    bind: (...v: unknown[]) => statement(query, v),
    first: async () => (sql.prepare(query).get(...(values as never[])) as unknown) ?? null,
    all: async () => ({ results: sql.prepare(query).all(...(values as never[])) }),
    run: async () => ({ meta: { changes: Number(sql.prepare(query).run(...(values as never[])).changes) } }),
  });
  const db = {
    prepare: (q: string) => statement(q),
    batch: async (list: { run: () => Promise<unknown> }[]) => {
      for (const s of list) await s.run();
      return [];
    },
  } as unknown as D1Database;
  return { db, sql };
}

const FIRM = "Test Firm";
const SUB = "350000000000000001_1";
const tab = (name: string) => `https://supplier.meesho.com/panel/v3/new/fulfillment/abcde/orders/${name}`;
const group = (type: "forward" | "exchange", o: { id: string; created: string; size: string; awb?: string; packet?: string }) => ({
  awb: o.awb, packet_id: o.packet, shipment_type: type, grouping_key: "x",
  orders: [{
    order_num: SUB.split("_")[0], created_iso: o.created,
    sub_orders: [{ shipment_type: type, id: o.id, sub_order_num: SUB, name: "Shirt set", quantity: 1, variation: o.size, product_sku: "SHIRT-1", price: 650 }],
  }],
});
const body = (...groups: unknown[]) => ({ data: { count: groups.length, groups } });
const sale = group("forward", { id: `${SUB}_FORWARD`, created: "2026-12-03T17:16:44+0530", size: "XL", awb: "111", packet: "P1" });
const swap = (n: number, awb?: string) => group("exchange", { id: `${SUB}_EXCHANGE_${n}`, created: "2026-12-10T11:01:06+0530", size: "L", awb, packet: awb && "P2" });

describe("Meesho exchanges", () => {
  const read = async (db: D1Database, page: string, ...groups: unknown[]) => applyPatches(db, FIRM, extract(body(...groups), tab(page)).patches);
  const order = (sql: DatabaseSync) => sql.prepare("SELECT order_date, size, status, awb FROM orders").all().map((r) => ({ ...r }));

  it("leaves the sale as it was when the exchange is cancelled", async () => {
    const { db, sql } = fakeD1();
    await read(db, "shipped", sale);
    await read(db, "cancelled", swap(1));
    expect(order(sql)).toEqual([{ order_date: "03-Dec-2026", size: "XL", status: "Shipped", awb: "111" }]);
    expect((await dailyOrders(db, { from: "10-Dec-2026" })).totals).toMatchObject({ orders: 0, cancelled: 0, exchanged: 0, netQty: 0 });
    // An older response read again does not bring it back.
    await read(db, "pending", swap(1));
    expect((await dailyOrders(db, { from: "10-Dec-2026" })).totals.exchanged).toBe(0);
  });

  it("counts a sent exchange as one piece out on its own day, and its label still finds the order", async () => {
    const { db, sql } = fakeD1();
    // Both on one page, the exchange last.
    await read(db, "shipped", sale, swap(2, "222"));
    expect(order(sql)).toEqual([{ order_date: "03-Dec-2026", size: "XL", status: "Shipped", awb: "111" }]);
    expect((await dailyOrders(db, { from: "03-Dec-2026" })).totals).toMatchObject({ orders: 1, netQty: 1 });
    expect((await dailyOrders(db, { from: "10-Dec-2026" })).totals).toMatchObject({ orders: 0, exchanged: 1, netQty: 1, money: 650 });
    expect(sql.prepare("SELECT sub_order_id FROM order_codes WHERE code = '222'").get()).toEqual({ sub_order_id: SUB });
  });

  it("does not add an order for the exchange of a sale from before the sync began", async () => {
    const { db, sql } = fakeD1();
    await read(db, "pending", swap(3));
    expect(order(sql)).toEqual([]);
  });
});
