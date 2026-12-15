import { describe, expect, it } from "vitest";
import { listedOrders } from "../src/listed.js";

const SYNC = "https://seller.flipkart.com/index.html#dashboard/my-orders";
const shipment = (orderId: string, history: Record<string, string>) => ({ orderId, statusHistory: history, shipmentOrderItems: [{ orderId }] });
const body = (hasMore: boolean, ...shipments: unknown[]) => ({
  data: { filteredShipmentGroups: { pageInfo: { hasMore }, shipmentGroups: [{ shipments }] } },
});

describe("Flipkart order lists", () => {
  it("names the open orders, and whether a sync read the whole list", () => {
    const list = body(false, shipment("OD111111111111", { acceptedTime: "x" }), shipment("OD222222222222", { shippedTime: "x" }));
    expect(listedOrders(list, SYNC)).toEqual({ open: ["OD111111111111"], wholeList: true });
    expect(listedOrders(body(false), SYNC)).toEqual({ open: [], wholeList: true });
  });

  it("does not take part of a list, or a page someone opened, as a whole read", () => {
    expect(listedOrders(body(true), SYNC)?.wholeList).toBe(false);
    expect(listedOrders(body(false), "https://seller.flipkart.com/index.html#dashboard/active-orders")?.wholeList).toBe(false);
  });

  it("ignores other responses", () => {
    expect(listedOrders({ items: [] }, SYNC)).toBeNull();
    expect(listedOrders(body(false), "https://supplier.meesho.com/")).toBeNull();
  });
});

describe("Flipkart orders picked up", () => {
  async function run() {
    const { DatabaseSync } = await import("node:sqlite");
    const { markUnlistedShipped } = await import("../src/listed.js");
    const sql = new DatabaseSync(":memory:");
    sql.exec(`CREATE TABLE orders (firm TEXT, sub_order_id TEXT, platform TEXT, status TEXT, status_rank INTEGER, breaching INTEGER,
        dirty INTEGER DEFAULT 0, updated_at TEXT, shipped_at TEXT);
      CREATE TABLE order_listed (firm TEXT, sub_order_id TEXT, at TEXT);
      INSERT INTO order_listed VALUES ('A', '', '2026-12-15T09:47:00Z'), ('A', 'GONE', '2026-12-15T06:50:00Z'),
        ('A', 'HERE', '2026-12-15T09:47:00Z'), ('A', 'NEW', '2026-12-15T06:50:00Z'), ('A', 'LATE', '2026-12-15T09:20:00Z');
      INSERT INTO orders VALUES ('A', 'GONE', 'Flipkart', 'Ready to Ship', 2, 1, 0, '2026-12-15T06:50:00Z', NULL),
        ('A', 'HERE', 'Flipkart', 'Ready to Ship', 2, 0, 0, '2026-12-15T06:50:00Z', NULL),
        ('A', 'LATE', 'Flipkart', 'Ready to Ship', 2, 0, 0, '2026-12-15T06:50:00Z', NULL),
        ('A', 'NEW', 'Flipkart', 'Pending', 1, 0, 0, '2026-12-15T06:50:00Z', NULL),
        ('A', 'MEESHO', 'Meesho', 'Ready to Ship', 2, 0, 0, '2026-12-01T00:00:00Z', NULL),
        ('B', 'OTHER', 'Flipkart', 'Ready to Ship', 2, 0, 0, '2026-12-01T00:00:00Z', NULL);`);
    const db = {
      prepare: (q: string) => ({
        bind: (...v: unknown[]) => ({ run: async () => ({ meta: { changes: Number(sql.prepare(q).run(...(v as never[])).changes) } }) }),
      }),
    } as unknown as D1Database;
    const changed = await markUnlistedShipped(db, "A", "2026-12-15T10:00:00Z");
    return { changed, rows: sql.prepare("SELECT sub_order_id AS id, status, status_rank AS rank, shipped_at AS at, breaching FROM orders ORDER BY id").all() };
  }

  it("marks a Ready to Ship order that has left every list as Shipped, provisionally", async () => {
    const { changed, rows } = await run();
    expect(changed).toBe(1);
    expect(rows.find((r) => r.id === "GONE")).toEqual({ id: "GONE", status: "Shipped", rank: 2, at: "2026-12-15T10:00:00Z", breaching: 0 });
  });

  it("leaves listed, recently listed, Pending, other firms' and other sites' orders alone", async () => {
    const { rows } = await run();
    expect(rows.filter((r) => r.status === "Shipped").map((r) => r.id)).toEqual(["GONE"]);
  });
});
