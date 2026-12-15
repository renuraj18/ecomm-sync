import { readdirSync, readFileSync } from "node:fs";
// @ts-expect-error Node's SQLite has no types here (the Worker code never uses it).
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { extractAmazon } from "../src/amazon.js";
import { normalizeTime } from "../src/dates.js";
import { applyPatches } from "../src/db.js";
import { extract } from "../src/extract.js";
import { extractFlipkart } from "../src/flipkart.js";
import { IMAGE_OF_ORDER, imageUrl } from "../src/images.js";

const MEESHO = "https://images.meesho.com/images/products/1/abc_512.jpg";
const FLIPKART = "https://img.fkcdn.com/image/xif0q/sari/a/b/c/x.jpeg";
const AMAZON = "https://m.media-amazon.com/images/I/abc._SR135,135_.jpg";
const meeshoPage = "https://supplier.meesho.com/panel/v3/new/fulfillment/abc/orders/pending";

/** Just enough of D1 over an in-memory SQLite, with the real migrations. */
function database() {
  const sql = new DatabaseSync(":memory:");
  for (const f of readdirSync("migrations").sort()) sql.exec(readFileSync(`migrations/${f}`, "utf8"));
  const statement = (query: string, args: (string | number | null)[] = []) => ({
    bind: (...next: (string | number | null)[]) => statement(query, next),
    all: async () => ({ results: sql.prepare(query).all(...args) }),
    run: async () => sql.prepare(query).run(...args),
  });
  const db = { prepare: (q: string) => statement(q), batch: async (all: ReturnType<typeof statement>[]) => Promise.all(all.map((s) => s.run())) };
  return { sql, db: db as unknown as D1Database };
}

describe("product photos", () => {
  it("accepts only https links on the three image servers", () => {
    expect(imageUrl(MEESHO)).toBe(MEESHO);
    expect(imageUrl("http://images.meesho.com/a.jpg")).toBeNull();
    expect(imageUrl("https://images.meesho.com.example.com/a.jpg")).toBeNull();
    expect(imageUrl('javascript:alert(1)')).toBeNull();
    expect(imageUrl(null)).toBeNull();
  });

  it("reads Meesho order and return photos", () => {
    const order = { sub_order_num: "1234567_1", image: MEESHO };
    expect(extract({ data: { groups: [order] } }, meeshoPage).patches[0]!.image).toBe(MEESHO);
    const back = { sub_order_num: "1234567_1", product_meta_data: { image_urls: [MEESHO] } };
    expect(extract({ data: [back] }, meeshoPage).patches[0]!.image).toBe(MEESHO);
  });

  it("reads Flipkart and Amazon photos", () => {
    const shipment = { orderId: "OD123456789012", shipmentContents: { shipmentGroupSpecs: [{ quantity: 1, listing: { product: { primaryImageUrl: FLIPKART } } }] } };
    expect(extractFlipkart({ data: { filteredShipmentGroups: { shipmentGroups: [{ shipments: [shipment] }] } } })[0]!.image).toBe(FLIPKART);
    const cancelled = { orderId: "OD123456789013", status: "CANCELLED", productImages: { image_url: FLIPKART } };
    expect(extractFlipkart({ items: [{ orderItems: [cancelled] }] })[0]!.image).toBe(FLIPKART);
    const order = { amazonOrderId: "111-2222222-3333333", orderItems: [{ imageUrl: AMAZON }] };
    expect(extractAmazon({ orders: [order] })[0]!.image).toBe(AMAZON);
  });

  it("keeps a photo without queueing the order for the sheet again", async () => {
    const { sql, db } = database();
    const order = { subOrderId: "A_1", sku: "S1", status: "Pending" };
    await applyPatches(db, "Firm", [order]);
    sql.exec("UPDATE orders SET dirty = 0");
    expect(await applyPatches(db, "Firm", [{ ...order, image: MEESHO }])).toBe(0);
    expect(sql.prepare("SELECT dirty FROM orders").get()).toEqual({ dirty: 0 });
    expect(sql.prepare("SELECT url FROM order_images").get()).toEqual({ url: MEESHO });
  });

  it("lends a photo to another order of the same SKU", async () => {
    const { sql, db } = database();
    await applyPatches(db, "Firm", [{ subOrderId: "A_1", sku: "S1", image: MEESHO }, { subOrderId: "B_1", sku: "S1" }, { subOrderId: "C_1", sku: "S2" }]);
    const rows = sql.prepare(`SELECT sub_order_id AS id, ${IMAGE_OF_ORDER} AS image FROM orders ORDER BY id`).all();
    expect(rows.map((r: { image: string | null }) => r.image)).toEqual([MEESHO, MEESHO, null]);
  });

  it("reads the order time in India time, and keeps it without queueing the order", async () => {
    expect(normalizeTime("2026-11-26T12:29:54+0530")).toBe("12:29");
    expect(normalizeTime("2026-11-30T17:30:56")).toBe("17:30");
    expect(normalizeTime("2026-11-30T20:00:00Z")).toBe("01:30");
    expect(normalizeTime(1794054839.276)).toBe(normalizeTime("1794054839"));
    expect(normalizeTime("27-Nov-2026")).toBeNull();
    expect(normalizeTime("2026-11-27")).toBeNull();
    const line = { sub_order_num: "1234567_1", created_iso: "2026-11-26T12:29:54+0530" };
    expect(extract({ data: { groups: [line] } }, meeshoPage).patches[0]!.orderTime).toBe("12:29");

    const { sql, db } = database();
    await applyPatches(db, "Firm", [{ subOrderId: "A_1", status: "Pending" }]);
    sql.exec("UPDATE orders SET dirty = 0");
    expect(await applyPatches(db, "Firm", [{ subOrderId: "A_1", orderTime: "12:29" }])).toBe(0);
    expect(sql.prepare("SELECT time FROM order_times").get()).toEqual({ time: "12:29" });
    expect(sql.prepare("SELECT dirty FROM orders").get()).toEqual({ dirty: 0 });
  });
});
