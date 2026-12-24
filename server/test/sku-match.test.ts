import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { saveSkuAutolink } from "../src/config.js";
import { autoLinkSkus, importSheet, keepLinks, mapSkus, saveMaster, skuOverview } from "../src/sku-master.js";
import { doubtfulLinks, kindOf, skuMatcher, type LinkedSku, type MatchSku } from "../src/sku-match.js";

const sku = (code: string, product: string, extra: Partial<MatchSku> = {}): MatchSku =>
  ({ platform: "Meesho", firm: "One", sku: code, product, price: 700, listingId: null, ...extra });
const link = (master: string, code: string, product: string, extra: Partial<MatchSku> = {}): LinkedSku => ({ ...sku(code, product, extra), master });
const masters = [
  { code: "NYLON", name: "Nylon 400" }, { code: "VS", name: "Vesti shirt" }, { code: "VST", name: "Vesti shirt tissue" },
  { code: "TRISHA", name: "Trisha" }, { code: "KUB-A", name: "Kubera pattu" }, { code: "KUB-B", name: "Kubera pattu combo" },
];
const colours = ["Maroon", "Navy", "Olive", "Peach", "Teal", "Rust"];
const linked: LinkedSku[] = [
  ...colours.map((c, i) => link("VS", `VS-FS-0${i}-${c.toUpperCase()}`, `Men's Dhoti Shirt Combo | White Cotton Dhoti with ${c} Border Shirt`)),
  ...colours.map((c, i) => link("NYLON", `SS-KOL-0${i}-${c.toUpperCase()}`, `${c} Soft Silk Kolam Saree Butta`, { listingId: "111" })),
  link("KUB-A", "KPK-1", "Matching Couple Set | Kubera Pattu Saree, Shirt and Vesti"), link("KUB-A", "KPK-2", "Matching Couple Set | Kubera Pattu Saree, Shirt and Vesti"),
  link("KUB-B", "KPS-1", "Festive Couple Wear | Saree with Shirt"), link("KUB-B", "KPS-2", "Festive Couple Wear | Saree with Shirt"),
];
const guess = skuMatcher(linked, masters);

describe("matching seller SKUs to master SKUs", () => {
  it("tells sarees, shirts, couple sets and kids' sets apart", () => {
    expect(kindOf(sku("x", "Kolam saree"))).toBe("saree");
    expect(kindOf(sku("x", "Men's Mundu Shirt Combo"))).toBe("shirt");
    expect(kindOf(sku("x", "Kolam Saree, Shirt & Vesti Combo"))).toBe("couple");
    expect(kindOf(sku("x", "Boys Shirt and Dhoti"))).toBe("kids");
    expect(kindOf(sku("x", "Embroidered Saree Blouse"))).toBe("blouse");
    expect(kindOf({ sku: "x", product: null })).toBeNull();
  });

  it("is sure when two signs agree", () => {
    expect(guess(sku("VS-FS-20-WINE", "Men's Dhoti Shirt Combo | White Cotton Dhoti with Wine Border Shirt"))).toMatchObject({ code: "VS", sure: true });
    expect(guess(sku("1402140612", "Red Kolam Soft Silk Saree Butta", { listingId: "111" }))).toMatchObject({ code: "NYLON", sure: true });
    expect(guess(sku("VS-FS-01-NAVY", "Something else", { firm: "Two" }))).toMatchObject({ code: "VS", sure: true });
  });

  it("only guesses on one sign, an odd price, another product's word, or signs that disagree", () => {
    const title = "Men's Dhoti Shirt Combo | White Cotton Dhoti with Wine Border Shirt";
    expect(guess(sku("991234567", title))).toMatchObject({ code: "VS", sure: false });
    const dear = guess(sku("VS-FS-20-WINE", title, { price: 1699 }));
    expect(dear).toMatchObject({ code: "VS", sure: false });
    expect(dear!.why).toContain("₹1699");
    expect(guess(sku("VS-FS-20-WINE", title.replace("Cotton", "Tissue")))!.sure).toBe(false);
    expect(guess(sku("KPS-9", "Matching Couple Set | Kubera Pattu Saree, Shirt and Vesti"))).toMatchObject({ sure: false, code: "KUB-A", other: "KUB-B" });
  });

  it("has no guess for something new", () => {
    expect(guess(sku("40 Mul saree", "Mul Cotton Handloom Saree"))).toBeNull();
    expect(guess(sku("VS-FS-20-WINE", "Boys Shirt and Dhoti"))).toBeNull();
  });

  it("lists links that many others speak against, and only those", () => {
    const wrong = link("TRISHA", "VS-FS-30-WINE", "Men's Dhoti Shirt Combo | White Cotton Dhoti with Wine Border Shirt");
    const all = [...linked, wrong];
    const doubts = doubtfulLinks(all, skuMatcher(all, masters));
    expect(doubts.map((d, i) => d && [all[i]!.sku, d.code]).filter(Boolean)).toEqual([["VS-FS-30-WINE", "VS"]]);
  });
});

/** Just enough of D1 over node:sqlite for these tests, with ?1-style and plain ? parameters. */
function fakeD1(): D1Database {
  const sql = new DatabaseSync(":memory:");
  sql.exec(`CREATE TABLE orders (platform TEXT, firm TEXT, sub_order_id TEXT, sku TEXT, product TEXT, price REAL, qty INTEGER, order_date TEXT, updated_at TEXT);
    CREATE TABLE order_images (firm TEXT, sub_order_id TEXT, url TEXT); CREATE TABLE prices (firm TEXT, sku TEXT, price REAL, updated_at TEXT);
    CREATE TABLE sku_price (platform TEXT, firm TEXT, sku TEXT, price REAL); CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT);
    CREATE TABLE firms (name TEXT, sheet_tab TEXT, store_id TEXT, flipkart_account TEXT, amazon_account TEXT, active INTEGER);
    INSERT INTO firms (name, sheet_tab, active) VALUES ('One', 'One', 1)`);
  for (const file of ["0008_sku_master", "0030_sku_listing", "0037_sku_autolink"]) {
    sql.exec(readFileSync(new URL(`../migrations/${file}.sql`, import.meta.url), "utf8"));
  }
  const statement = (query: string, values: unknown[] = []) => ({
    bind: (...v: unknown[]) => statement(query, v),
    all: async () => ({ results: sql.prepare(query).all(...(values as never[])) }),
    first: async () => sql.prepare(query).get(...(values as never[])) ?? null,
    run: async () => { sql.prepare(query).run(...(values as never[])); },
  });
  return {
    prepare: (q: string) => statement(q),
    batch: async (list: { run: () => Promise<unknown> }[]) => { for (const s of list) await s.run(); },
  } as unknown as D1Database;
}

const NEW = { platform: "Meesho", firm: "One", sku: "VS-FS-20-WINE" };
async function shop() {
  const db = fakeD1();
  await saveMaster(db, { code: "VS", product: "Vesti shirt" });
  await saveMaster(db, { code: "OTHER", product: "Trisha" });
  let n = 0;
  const order = (code: string, colour: string) => db.prepare("INSERT INTO orders VALUES ('Meesho', 'One', ?, ?, ?, 700, 1, '20-Dec-2026', '')")
    .bind(String(++n), code, `Men's Dhoti Shirt Combo | White Cotton Dhoti with ${colour} Border Shirt`).run();
  for (const [i, c] of colours.entries()) {
    await order(`VS-FS-0${i}`, c);
    await mapSkus(db, { items: [{ ...NEW, sku: `VS-FS-0${i}` }], code: "VS" });
  }
  await order(NEW.sku, "Wine");
  const one = async (code = NEW.sku) => (await skuOverview(db)).skus.find((s) => s.sku === code)!;
  return { db, one, order };
}

describe("linking seller SKUs by themselves", () => {
  it("links a sure match once, and says why", async () => {
    const { db, one } = await shop();
    expect(await one()).toMatchObject({ master: null, guess: { code: "VS", sure: true }, auto: null });
    expect(await autoLinkSkus(db)).toEqual({ linked: 1 });
    const now = await one();
    expect(now).toMatchObject({ master: "VS", guess: null });
    expect(now.auto).toBeTruthy();
    expect(await autoLinkSkus(db)).toEqual({ linked: 0 });
  });

  it("never links again what was undone, until it is linked by hand", async () => {
    const { db, one } = await shop();
    await autoLinkSkus(db);
    await mapSkus(db, { items: [NEW], code: "" });
    expect(await autoLinkSkus(db)).toEqual({ linked: 0 });
    expect(await one()).toMatchObject({ master: null, undone: true });
    await mapSkus(db, { items: [NEW], code: "OTHER" });
    expect(await one()).toMatchObject({ master: "OTHER", auto: null, undone: false });
  });

  it("does nothing when turned off", async () => {
    const { db, one } = await shop();
    await saveSkuAutolink(db, false);
    expect(await autoLinkSkus(db)).toEqual({ linked: 0 });
    expect((await one()).master).toBeNull();
    expect((await skuOverview(db)).autolink).toBe(false);
  });

  it("doesn't learn from its own links", async () => {
    const { db, one, order } = await shop();
    await order("ZZ-1", "Pink");
    await db.prepare("INSERT INTO sku_map VALUES ('Meesho', 'One', 'ZZ-1', 'OTHER')").run();
    await db.prepare("INSERT INTO sku_autolink VALUES ('Meesho', 'One', 'ZZ-1', 'OTHER', 'linked', '', '')").run();
    await order("ZZ-2", "Plum");
    expect((await one("ZZ-2")).guess).toMatchObject({ code: "VS", other: null });
  });

  it("follows a renamed master SKU, and counts a link from a sheet as made by hand", async () => {
    const { db, one } = await shop();
    await autoLinkSkus(db);
    await saveMaster(db, { code: "VESTI", oldCode: "VS", product: "Vesti shirt" });
    expect((await one()).auto).toBeTruthy();
    await importSheet(db, { rows: [["Platform", "Firm", "Seller SKU", "Master SKU"], ["Meesho", "One", NEW.sku, "OTHER"]], apply: true });
    expect(await one()).toMatchObject({ master: "OTHER", auto: null });
  });

  it("stops listing a link as wrong once it is said to be right", async () => {
    const { db, one } = await shop();
    await mapSkus(db, { items: [NEW], code: "OTHER" });
    expect((await one()).better).toMatchObject({ code: "VS" });
    await keepLinks(db, { items: [NEW] });
    expect((await one()).better).toBeNull();
  });
});
