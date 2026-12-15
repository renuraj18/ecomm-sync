import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { formatSheetDate } from "../src/dates.js";
import { readListings, saveListings, setListing, topSkus } from "../src/listings.js";

const MEESHO = "https://supplier.meesho.com/panel/v3/new/services/abc/inventory";
const FLIPKART = "https://seller.flipkart.com/index.html#dashboard/my-orders";
const AMAZON = "https://sellercentral.amazon.in/orders-v3";

/** Just enough of D1 over node:sqlite, with the real sku_listing table. */
function fakeD1(): D1Database {
  const sql = new DatabaseSync(":memory:");
  sql.exec(`CREATE TABLE orders (firm TEXT, sub_order_id TEXT, platform TEXT, sku TEXT, product TEXT, status TEXT, return_type TEXT, order_date TEXT);
    CREATE TABLE order_images (firm TEXT, sub_order_id TEXT, url TEXT);
    CREATE TABLE sku_map (platform TEXT, firm TEXT, sku TEXT COLLATE NOCASE, master_code TEXT COLLATE NOCASE, PRIMARY KEY (platform, firm, sku));
    CREATE TABLE sku_product (id INTEGER PRIMARY KEY, name TEXT, category TEXT DEFAULT '', variety TEXT DEFAULT '', cost REAL);
    CREATE TABLE sku_master (code TEXT PRIMARY KEY COLLATE NOCASE, product_id INTEGER, colour TEXT DEFAULT '', type TEXT DEFAULT 'single', components TEXT DEFAULT '[]', cost REAL);`);
  sql.exec(readFileSync(new URL("../migrations/0030_sku_listing.sql", import.meta.url), "utf8"));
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

describe("reading marketplace IDs", () => {
  it("Meesho: the catalog a product sits under, by style ID and size SKU ID", () => {
    const search = { count: 1, catalogs: [{ id: 636460280, name: "Shirts", product_groups: [{ products: [
      { id: 1189876819, style_id: "VS-PCF07KG-16-MINTGREEN", sku_id: "VS-PCF07KG-16-MINTGREEN-S", variation: "S" },
      { id: 1189876819, style_id: "VS-PCF07KG-16-MINTGREEN", sku_id: "VS-PCF07KG-16-MINTGREEN-M", variation: "M" },
    ] }] }] };
    expect(readListings(MEESHO, search)).toEqual([
      { platform: "Meesho", sku: "VS-PCF07KG-16-MINTGREEN", listingId: "636460280", productId: "1189876819" },
      { platform: "Meesho", sku: "VS-PCF07KG-16-MINTGREEN-S", listingId: "636460280", productId: "1189876819" },
      { platform: "Meesho", sku: "VS-PCF07KG-16-MINTGREEN-M", listingId: "636460280", productId: "1189876819" },
    ]);
  });
  it("Meesho: catalog_id on the product itself; campaigns without a SKU are skipped", () => {
    const body = { data: [{ catalog_id: 545592035, product_id: 1041538162, sku_id: "OFEB007", name: "Blouse" }], campaigns: [{ catalog_id: 628308984, status: "LIVE" }] };
    expect(readListings(MEESHO, body)).toEqual([{ platform: "Meesho", sku: "OFEB007", listingId: "545592035", productId: "1041538162" }]);
    expect(readListings(MEESHO, { product_metadata: { product_id: 1177700848, catalog_id: 629333157, style_id: "VS-FEK-22-VIOLET" } }))
      .toEqual([{ platform: "Meesho", sku: "VS-FEK-22-VIOLET", listingId: "629333157", productId: "1177700848" }]);
  });
  it("Flipkart: FSN beside the SKU on order lines", () => {
    const body = { data: { orders: [{ items: [{ product: { fsn: "ETHHT6UAKA2JWZT8", sku: "Nov_vai_002", size: "SMALL" } }] }] } };
    expect(readListings(FLIPKART, body)).toEqual([{ platform: "Flipkart", sku: "Nov_vai_002", listingId: "ETHHT6UAKA2JWZT8", productId: "" }]);
  });
  it("Amazon: ASIN on order lists, order details and the inventory page", () => {
    expect(readListings(AMAZON, { orders: [{ orderItems: [{ asin: "B0HK8DV9FC", sellerSku: "Khadi Cotton Saree- Royal Blue" }] }] }))
      .toEqual([{ platform: "Amazon", sku: "Khadi Cotton Saree- Royal Blue", listingId: "B0HK8DV9FC", productId: "" }]);
    expect(readListings(AMAZON, { orderItems: [{ ASIN: "B0HRG135HN", SellerSKU: "AMZ-1" }] })[0]?.listingId).toBe("B0HRG135HN");
    expect(readListings(AMAZON, { data: { listingsV2: { listings: [{ coreListingFields: { asin: "B0HVDWZ7TX", sku: "AMZ-KJC-KG-G5-CR" } }] } } })[0]?.sku).toBe("AMZ-KJC-KG-G5-CR");
  });
  it("ignores values that don't look like that site's ID", () => {
    expect(readListings(AMAZON, { asin: "not-an-asin", sellerSku: "X" })).toEqual([]);
    expect(readListings("https://example.com/", { asin: "B0HK8DV9FC", sellerSku: "X" })).toEqual([]);
  });
});

describe("saving IDs", () => {
  it("a typed ID wins over later reads; clearing it lets reads fill it again", async () => {
    const db = fakeD1();
    const read = (id: string, at: string) => saveListings(db, "A", [{ platform: "Amazon", sku: "S1", listingId: id, productId: "" }], at);
    await read("B0AAAAAAAA", "2026-12-01T00:00:00Z");
    await setListing(db, { platform: "Amazon", firm: "A", sku: "s1", listingId: "b0bbbbbbbb" });
    await read("B0CCCCCCCC", "2026-12-20T00:00:00Z");
    const row = async () => (await db.prepare("SELECT listing_id, typed FROM sku_listing").all()).results;
    expect(await row()).toEqual([{ listing_id: "B0BBBBBBBB", typed: 1 }]);
    await setListing(db, { platform: "Amazon", firm: "A", sku: "S1", listingId: "" });
    await read("B0CCCCCCCC", "2026-12-20T00:00:00Z");
    expect(await row()).toEqual([{ listing_id: "B0CCCCCCCC", typed: 0 }]);
    // An older response read again doesn't undo a newer one.
    await read("B0AAAAAAAA", "2026-12-01T00:00:00Z");
    expect(await row()).toEqual([{ listing_id: "B0CCCCCCCC", typed: 0 }]);
    await expect(setListing(db, { platform: "Meesho", firm: "A", sku: "S1", listingId: "abc" })).rejects.toThrow(/number/);
  });
});

describe("top performers", () => {
  it("ranks master SKUs by orders not cancelled, hides high returns, and groups IDs per catalog", async () => {
    const db = fakeD1();
    const now = Date.parse("2026-12-15T06:00:00Z");
    const today = formatSheetDate(now), old = formatSheetDate(now - 40 * 86_400_000);
    const orders: [string, string, string, string, string | null, string][] = [
      // id, platform, sku, status, return_type, date
      ["1", "Meesho", "VS-RED-S", "Shipped", null, today],
      ["2", "Meesho", "VS-RED-M", "Shipped", null, today],
      ["3", "Flipkart", "fk-red", "Shipped", null, today],
      ["4", "Meesho", "VS-RED-S", "Cancelled", null, today],
      ["5", "Meesho", "KOL-1", "Returned", "Customer", today],
      ["6", "Meesho", "KOL-1", "Shipped", null, today],
      ["7", "Meesho", "LOOSE", "Shipped", null, today],
      ["8", "Meesho", "PHOTO-ONLY", "Shipped", null, today],
      ["9", "Meesho", "VS-RED-S", "Shipped", null, old],
    ];
    for (const [id, platform, sku, status, ret, date] of orders) {
      await db.prepare("INSERT INTO orders VALUES ('A', ?, ?, ?, 'Shirt', ?, ?, ?)").bind(id, platform, sku, status, ret, date).run();
    }
    await db.prepare("INSERT INTO order_images VALUES ('A', '8', 'https://images.meesho.com/images/products/1189876819/k8yrn_512.jpg')").run();
    await db.prepare("INSERT INTO sku_product (id, name) VALUES (1, 'Vesti Shirt'), (2, 'Kolam')").run();
    await db.prepare("INSERT INTO sku_master (code, product_id, colour) VALUES ('VS-RED', 1, 'Red'), ('KOL', 2, '')").run();
    for (const [platform, sku, code] of [["Meesho", "VS-RED-S", "VS-RED"], ["Meesho", "VS-RED-M", "VS-RED"], ["Flipkart", "FK-RED", "VS-RED"], ["Meesho", "KOL-1", "KOL"]]) {
      await db.prepare("INSERT INTO sku_map VALUES (?, 'A', ?, ?)").bind(platform, sku, code).run();
    }
    await saveListings(db, "A", [
      { platform: "Meesho", sku: "VS-RED-S", listingId: "636460280", productId: "1189876819" },
      { platform: "Meesho", sku: "VS-RED-M", listingId: "636460280", productId: "" },
    ], "2026-12-15T00:00:00Z");
    const r = await topSkus(db, { days: "30", maxReturns: "30" }, now);
    expect(r.masters.map((m) => [m.code, m.orders, m.returnPct])).toEqual([["VS-RED", 3, 0]]);
    expect(r.masters[0]!.product).toBe("Vesti Shirt");
    expect(r.masters[0]!.ads).toEqual([
      { platform: "Meesho", firm: "A", listingId: "636460280", skus: ["VS-RED-M", "VS-RED-S"], orders: 2, returns: 0 },
      { platform: "Flipkart", firm: "A", listingId: null, skus: ["fk-red"], orders: 1, returns: 0 },
    ]);
    expect(r.hiddenForReturns).toBe(1); // KOL: 1 of 2 returned
    // Not linked; PHOTO-ONLY finds its catalog by the product ID in its photo.
    expect(r.unlinked.map((s) => [s.sku, s.listingId])).toEqual([["LOOSE", null], ["PHOTO-ONLY", "636460280"]]);
    expect((await topSkus(db, { days: "30", maxReturns: "50" }, now)).masters.map((m) => m.code)).toEqual(["VS-RED", "KOL"]);
  });
});
