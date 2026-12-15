import { formatSheetDate } from "./dates.js";
import { UserError } from "./errors.js";
import { platformOfUrl } from "./sites.js";
import type { Platform } from "./types.js";

/**
 * The marketplace's own ID of each seller SKU: the Meesho catalog ID (what
 * Meesho Ads runs on), the Flipkart FSN and the Amazon ASIN. They are read
 * from the panel responses the extension already sends, or typed on the SKUs
 * tab, and kept in `sku_listing`.
 */

export interface Listing {
  platform: Platform;
  sku: string;
  listingId: string;
  /** Meesho's product ID (also in an order's photo link); "" when not known. */
  productId: string;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" || typeof v === "number" ? String(v).trim() : "");
const first = (o: Obj, keys: string[]) => keys.map((k) => str(o[k])).find(Boolean) ?? "";

/** What each marketplace's ID looks like; anything else is not taken. */
export const ID_FORMS: Record<Platform, RegExp> = {
  Meesho: /^\d{6,12}$/,
  Flipkart: /^[A-Z0-9]{16}$/,
  Amazon: /^[A-Z0-9]{10}$/,
};
export const ID_NAMES: Record<Platform, string> = { Meesho: "Catalog ID", Flipkart: "FSN", Amazon: "ASIN" };

/** Every seller SKU in one panel response that comes with its marketplace ID. */
export function readListings(pageUrl: string, body: unknown): Listing[] {
  const platform = platformOfUrl(pageUrl);
  if (!platform || body === null || typeof body !== "object") return [];
  const out = new Map<string, Listing>();
  const add = (sku: string, listingId: string, productId = "") => {
    if (!sku || sku.length > 120 || !ID_FORMS[platform].test(listingId)) return;
    const key = sku.toLowerCase();
    const held = out.get(key);
    if (!held || (!held.productId && productId)) out.set(key, { platform, sku, listingId, productId: held?.productId || productId });
  };

  // Meesho: a catalog ID on the object itself (catalog_id), or from the catalog
  // it sits under ({ catalogs: [{ id, products: [...] }] } on the inventory and search pages).
  function meesho(node: unknown, catalog: string): void {
    if (Array.isArray(node)) return node.forEach((x) => meesho(x, catalog));
    if (!isObj(node)) return;
    const cat = first(node, ["catalog_id", "catalogId"]) || catalog;
    const style = first(node, ["style_id", "sku_id", "product_sku"]);
    if (cat) {
      const productId = str(node.product_id) || (style ? str(node.id) : "");
      // Orders carry either the style ID or the size's SKU ID, so both are kept.
      for (const sku of new Set([str(node.style_id), str(node.sku_id), str(node.product_sku)].filter(Boolean))) add(sku, cat, /^\d+$/.test(productId) ? productId : "");
    }
    for (const [k, v] of Object.entries(node)) {
      if (k === "catalogs" && Array.isArray(v)) v.forEach((c) => meesho(c, isObj(c) ? str(c.id) || cat : cat));
      else if (v && typeof v === "object") meesho(v, cat);
    }
  }

  // Flipkart and Amazon: the ID and the seller SKU on the same object.
  function paired(node: unknown, idKeys: string[], skuKeys: string[]): void {
    if (Array.isArray(node)) return node.forEach((x) => paired(x, idKeys, skuKeys));
    if (!isObj(node)) return;
    const id = first(node, idKeys).toUpperCase();
    const sku = first(node, skuKeys);
    if (id && sku) add(sku, id);
    for (const v of Object.values(node)) if (v && typeof v === "object") paired(v, idKeys, skuKeys);
  }

  if (platform === "Meesho") meesho(body, "");
  else if (platform === "Flipkart") paired(body, ["fsn", "fsnId"], ["sku", "skuId", "sku_id", "sellerSku"]);
  else paired(body, ["asin", "ASIN"], ["sellerSku", "SellerSKU", "sellerSKU", "sku"]);
  return [...out.values()];
}

/** Saves IDs read at `at`. A typed ID is never replaced; an unchanged one isn't written again. */
export async function saveListings(db: D1Database, firm: string, listings: Listing[], at: string): Promise<void> {
  if (!listings.length) return;
  const save = db.prepare(
    `INSERT INTO sku_listing (platform, firm, sku, listing_id, product_id, typed, at) VALUES (?, ?, ?, ?, NULLIF(?, ''), 0, ?)
     ON CONFLICT (platform, firm, sku) DO UPDATE SET listing_id = excluded.listing_id,
       product_id = COALESCE(excluded.product_id, sku_listing.product_id), at = excluded.at
     WHERE sku_listing.typed = 0 AND excluded.at >= sku_listing.at
       AND (sku_listing.listing_id <> excluded.listing_id OR (excluded.product_id IS NOT NULL AND sku_listing.product_id IS NOT excluded.product_id))`,
  );
  for (let i = 0; i < listings.length; i += 50) {
    await db.batch(listings.slice(i, i + 50).map((l) => save.bind(l.platform, firm, l.sku, l.listingId, l.productId, at)));
  }
}

/** Types a seller SKU's ID; a blank one removes it, so the next read can learn it again. */
export async function setListing(db: D1Database, input: { platform?: unknown; firm?: unknown; sku?: unknown; listingId?: unknown }) {
  const platform = str(input.platform) as Platform, firm = str(input.firm), sku = str(input.sku);
  if (!ID_FORMS[platform] || !firm || !sku) throw new UserError("Each SKU needs its platform and firm.");
  const id = str(input.listingId).replace(/\s+/g, "").toUpperCase();
  if (!id) {
    await db.prepare("DELETE FROM sku_listing WHERE platform = ? AND firm = ? AND sku = ?").bind(platform, firm, sku).run();
    return { listingId: null };
  }
  if (!ID_FORMS[platform].test(id)) {
    const looks = { Meesho: "a number like 545592035", Flipkart: "16 letters and digits like ETHHT6UAKA2JWZT8", Amazon: "10 letters and digits like B0HK8DV9FC" }[platform];
    throw new UserError(`A ${platform} ${ID_NAMES[platform]} is ${looks}.`);
  }
  await db
    .prepare(`INSERT INTO sku_listing (platform, firm, sku, listing_id, typed, at) VALUES (?, ?, ?, ?, 1, ?)
      ON CONFLICT (platform, firm, sku) DO UPDATE SET listing_id = excluded.listing_id, typed = 1, at = excluded.at`)
    .bind(platform, firm, sku, id, new Date().toISOString())
    .run();
  return { listingId: id };
}

export interface ListingRow {
  platform: string;
  firm: string;
  sku: string;
  listing_id: string;
  product_id: string | null;
  typed: number;
}

export async function readListingRows(db: D1Database): Promise<ListingRow[]> {
  return (await db.prepare("SELECT platform, firm, sku, listing_id, product_id, typed FROM sku_listing").all<ListingRow>()).results;
}

/** Looks a seller SKU's ID up: by the SKU, else (Meesho) by the product ID in its order photo. */
export function listingFinder(rows: ListingRow[]) {
  const bySku = new Map<string, ListingRow>();
  const byProduct = new Map<string, ListingRow>();
  for (const r of rows) {
    bySku.set(`${r.platform}\n${r.firm}\n${r.sku.toLowerCase()}`, r);
    if (r.product_id) byProduct.set(`${r.platform}\n${r.firm}\n${r.product_id}`, r);
  }
  return (s: { platform: string; firm: string; sku: string; image?: string | null }): { id: string; typed: boolean } | null => {
    const own = bySku.get(`${s.platform}\n${s.firm}\n${s.sku.toLowerCase()}`);
    if (own) return { id: own.listing_id, typed: own.typed === 1 };
    const pid = s.platform === "Meesho" ? /\/images\/products\/(\d+)\//.exec(s.image ?? "")?.[1] : undefined;
    const viaPhoto = pid ? byProduct.get(`${s.platform}\n${s.firm}\n${pid}`) : undefined;
    return viaPhoto ? { id: viaPhoto.listing_id, typed: false } : null;
  };
}

/* Top performers: the master SKUs selling best lately, with the IDs to run ads on. */

export interface SellerStats {
  platform: string;
  firm: string;
  sku: string;
  product: string | null;
  image: string | null;
  orders: number;
  returns: number;
  cancels: number;
  master: string | null;
}
export interface TopOptions {
  days: number;
  maxReturns: number;
  limit: number;
}
export interface AdRow {
  platform: string;
  firm: string;
  listingId: string | null;
  skus: string[];
  orders: number;
  returns: number;
}

/** Same as IS_RETURN on the Overview (today.ts), kept here to avoid an import loop. */
const IS_RETURN = "(status LIKE 'Return%' OR return_type IS NOT NULL)";

const pct = (part: number, whole: number) => (whole ? Math.round((part * 100) / whole) : 0);

/**
 * Ranks master SKUs (and seller SKUs not linked yet) by orders that weren't
 * cancelled, leaving out those whose returns are above maxReturns %. Each
 * master SKU's IDs are listed once per site, firm and ID: a Meesho catalog
 * holding several sizes or colours is one row.
 */
export function rankTop(stats: SellerStats[], find: ReturnType<typeof listingFinder>, masters: Map<string, { product: string; colour: string }>, o: TopOptions) {
  type Group = { code: string; product: string; colour: string; orders: number; returns: number; cancels: number; image: string | null; skus: (SellerStats & { listingId: string | null })[]; ads: AdRow[] };
  const groups = new Map<string, Group>();
  const unlinked: (SellerStats & { listingId: string | null; returnPct: number })[] = [];
  for (const s of stats) {
    const row = { ...s, listingId: find(s)?.id ?? null };
    if (!s.master) {
      unlinked.push({ ...row, returnPct: pct(s.returns, s.orders) });
      continue;
    }
    const code = s.master.toUpperCase();
    const m = masters.get(code);
    const g = groups.get(code) ?? { code: s.master, product: m?.product ?? "", colour: m?.colour ?? "", orders: 0, returns: 0, cancels: 0, image: null, skus: [], ads: [] };
    g.orders += s.orders; g.returns += s.returns; g.cancels += s.cancels;
    g.image ??= s.image;
    g.skus.push(row);
    groups.set(code, g);
  }
  for (const g of groups.values()) {
    g.skus.sort((a, b) => b.orders - a.orders || a.sku.localeCompare(b.sku));
    for (const s of g.skus) {
      const ad = g.ads.find((a) => a.platform === s.platform && a.firm === s.firm && a.listingId === s.listingId && (a.listingId !== null || a.skus[0] === s.sku));
      if (ad) { ad.skus.push(s.sku); ad.orders += s.orders; ad.returns += s.returns; }
      else g.ads.push({ platform: s.platform, firm: s.firm, listingId: s.listingId, skus: [s.sku], orders: s.orders, returns: s.returns });
    }
    g.ads.sort((a, b) => b.orders - a.orders);
  }
  const sold = <T extends { orders: number; returns: number }>(x: T) => x.orders > 0;
  const keep = <T extends { orders: number; returns: number }>(x: T) => pct(x.returns, x.orders) <= o.maxReturns;
  const order = <T extends { orders: number; returns: number }>(a: T, b: T) => b.orders - a.orders || a.returns - b.returns;
  const all = [...groups.values()].filter(sold);
  const top = all.filter(keep).sort(order).slice(0, o.limit).map((g) => ({ ...g, returnPct: pct(g.returns, g.orders) }));
  return {
    masters: top,
    hiddenForReturns: all.filter((g) => !keep(g)).length,
    unlinked: unlinked.filter(sold).filter(keep).sort(order).slice(0, o.limit),
  };
}

const whole = (v: unknown, d: number, min: number, max: number) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && v !== null && v !== "" ? Math.min(max, Math.max(min, n)) : d;
};

export async function topSkus(db: D1Database, q: { days?: unknown; maxReturns?: unknown; limit?: unknown; platform?: unknown; firm?: unknown }, now = Date.now()) {
  const o: TopOptions = { days: whole(q.days, 30, 1, 180), maxReturns: whole(q.maxReturns, 30, 0, 100), limit: whole(q.limit, 20, 1, 200) };
  // Order dates are text like 05-Dec-2026, so the days are listed.
  const days = Array.from({ length: o.days }, (_, i) => formatSheetDate(now - i * 86_400_000));
  const platform = str(q.platform) || null, firm = str(q.firm) || null;
  const [{ results: stats }, { results: masterRows }, rows] = await Promise.all([
    db.prepare(
      `SELECT o.platform, o.firm, TRIM(o.sku) AS sku, MAX(o.product) AS product, MAX(i.url) AS image,
         SUM(o.status <> 'Cancelled') AS orders, SUM(o.status <> 'Cancelled' AND ${IS_RETURN}) AS returns,
         SUM(o.status = 'Cancelled') AS cancels,
         (SELECT m.master_code FROM sku_map m WHERE m.platform = o.platform AND m.firm = o.firm AND m.sku = TRIM(o.sku)) AS master
       FROM orders o LEFT JOIN order_images i ON i.firm = o.firm AND i.sub_order_id = o.sub_order_id
       WHERE TRIM(COALESCE(o.sku, '')) <> '' AND o.order_date IN (SELECT value FROM json_each(?1))
         AND (?2 IS NULL OR o.platform = ?2) AND (?3 IS NULL OR o.firm = ?3)
       GROUP BY o.platform, o.firm, TRIM(o.sku) COLLATE NOCASE`,
    ).bind(JSON.stringify(days), platform, firm).all<SellerStats>(),
    db.prepare("SELECT m.code, p.name, p.variety, m.colour FROM sku_master m LEFT JOIN sku_product p ON p.id = m.product_id")
      .all<{ code: string; name: string | null; variety: string | null; colour: string }>(),
    readListingRows(db),
  ]);
  const masters = new Map(masterRows.map((m) => [m.code.toUpperCase(), { product: [m.name, m.variety].filter(Boolean).join(" · "), colour: m.colour }]));
  return { ...o, from: days[days.length - 1], to: days[0], ...rankTop(stats, listingFinder(rows), masters, o) };
}
