import { UserError } from "./errors.js";
import { SITES } from "./sites.js";
import { getSkuAutolink, listFirms } from "./config.js";
import { listingFinder, readListingRows } from "./listings.js";
import { doubtfulLinks, skuMatcher, type Guess } from "./sku-match.js";

/**
 * The SKU master: products with a cost, master SKUs under them, and the
 * seller-site SKUs of each firm mapped to those. The model is meesho-pnl's,
 * whose saved master can be imported.
 */

export interface Component {
  code: string;
  qty: number;
}
export interface Product {
  id: number;
  name: string;
  category: string;
  variety: string;
  cost: number | null;
}
export interface Master {
  code: string;
  productId: number;
  colour: string;
  type: "single" | "combo";
  components: Component[];
  cost: number | null;
}

/** SQL for the master SKU of a row of `orders`. */
export const MASTER_OF_ORDER = `(SELECT m.master_code FROM sku_map m
  WHERE m.platform = orders.platform AND m.firm = orders.firm AND m.sku = TRIM(orders.sku))`;

// Order dates are text like 30-Nov-2026.
const NEWEST_ORDER = `substr(order_date, 8) DESC, instr('JanFebMarAprMayJunJulAugSepOctNovDec', substr(order_date, 4, 3)) DESC,
  substr(order_date, 1, 2) DESC, updated_at DESC`;
/** The price on Meesho's inventory page, for a SKU no order has priced. */
const INVENTORY_PRICE = (row: string) => `(SELECT i.price FROM prices i WHERE ${row}.platform = 'Meesho'
  AND i.firm = ${row}.firm AND i.sku = ${row}.sku COLLATE NOCASE ORDER BY i.updated_at DESC LIMIT 1)`;

const text = (v: unknown) => String(v ?? "").trim();
const norm = (s: unknown) => text(s).toLowerCase().replace(/[^a-z0-9]/g, "");

function cost(v: unknown): number | null {
  if (v === null || v === undefined || text(v) === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new UserError("A cost must be a number, 0 or more.");
  return n;
}

/** "KOL-WINE + 2x VS-WINE" → [{ code, qty }] */
export function parseComponents(input: string): Component[] {
  return text(input).split(/[+,]/).map(text).filter(Boolean).map((part) => {
    const m = part.match(/^(\d+)\s*[x×*]\s*(.+)$/i);
    return m ? { code: text(m[2]).toUpperCase(), qty: Number(m[1]) } : { code: part.toUpperCase(), qty: 1 };
  });
}

/** A master SKU's own cost if set; else a combo adds up its parts and a single takes its product's. */
export function masterCost(masters: Master[], products: Product[], code: string, seen = new Set<string>()): number | null {
  const m = masters.find((x) => x.code.toUpperCase() === code.toUpperCase());
  if (!m || seen.has(m.code)) return null;
  if (m.cost !== null) return m.cost;
  if (m.type !== "combo" || !m.components.length) return products.find((p) => p.id === m.productId)?.cost ?? null;
  const inner = new Set(seen).add(m.code);
  let total = 0;
  for (const c of m.components) {
    const part = masterCost(masters, products, c.code, inner);
    if (part === null) return null;
    total += part * c.qty;
  }
  return Math.round(total * 100) / 100;
}

/** meesho-pnl names accounts "shanthi-tex" and "key2global": the firm of that name, else sharing its first word. */
export function firmForAccount(account: string, firms: string[]): string | null {
  const exact = firms.find((f) => norm(f) === norm(account));
  if (exact) return exact;
  const first = norm(account.split(/[-_ ]/)[0]);
  const close = firms.filter((f) => norm(f.split(/[-_ ]/)[0]) === first);
  return first && close.length === 1 ? close[0]! : null;
}

interface Listed {
  platform: string;
  image?: string | null;
  firm: string;
  sku: string;
  product: string | null;
  orders: number;
  /** What one piece sells for on the site; null when no price has been read. */
  price?: number | null;
  master: string | null;
}

const skuKey = (s: { platform: string; firm: string; sku: string }) => `${s.platform}\n${s.firm}\n${s.sku.toLowerCase()}`;

export async function readMaster(db: D1Database) {
  const [{ results: products }, { results: rows }] = await Promise.all([
    db.prepare("SELECT id, name, category, variety, cost FROM sku_product ORDER BY name").all<Product>(),
    db.prepare("SELECT code, product_id AS productId, colour, type, components, cost FROM sku_master ORDER BY code")
      .all<Omit<Master, "components"> & { components: string }>(),
  ]);
  const masters: Master[] = rows.map((r) => ({ ...r, components: JSON.parse(r.components) as Component[] }));
  return { products, masters };
}

interface AutoRow {
  platform: string;
  firm: string;
  sku: string;
  master_code: string;
  state: "linked" | "undone" | "kept";
  why: string;
  at: string;
}
const readAuto = async (db: D1Database) =>
  (await db.prepare("SELECT platform, firm, sku, master_code, state, why, at FROM sku_autolink").all<AutoRow>()).results;

type Priced = Listed & { listingId: string | null };

/** The guesser, taught by the links made or left standing by a person: not by the automatic ones, so a wrong one can't spread. */
function matcherFor(skus: Priced[], masters: Master[], products: Product[], auto: Map<string, AutoRow>) {
  const byHand = skus.filter((s) => s.master && !linkedByItself(s, auto));
  return {
    byHand,
    guess: skuMatcher(byHand.map((s) => ({ ...s, master: s.master! })), masters.map((m) => {
      const p = products.find((x) => x.id === m.productId);
      return { code: m.code, name: [p?.name, p?.variety].filter(Boolean).join(" ") };
    })),
  };
}
function linkedByItself(s: Listed, auto: Map<string, AutoRow>): AutoRow | null {
  const a = auto.get(skuKey(s));
  return a?.state === "linked" && s.master?.toUpperCase() === a.master_code.toUpperCase() ? a : null;
}

/** Everything the SKUs tab shows: the master SKUs, and every SKU seen on orders or mapped. */
export async function skuOverview(db: D1Database) {
  const [{ products, masters }, autoRows, autoOn, listingRows, { results: typed }, { results: seen }] = await Promise.all([
    readMaster(db),
    readAuto(db),
    getSkuAutolink(db),
    readListingRows(db),
    db.prepare("SELECT platform, firm, sku, price FROM sku_price").all<{ platform: string; firm: string; sku: string; price: number }>(),
    db.prepare(
      `WITH seen AS (
         SELECT platform, firm, TRIM(sku) AS sku, MAX(product) AS product, COUNT(*) AS orders
         FROM orders WHERE TRIM(COALESCE(sku, '')) <> '' GROUP BY platform, firm, TRIM(sku) COLLATE NOCASE
       ),
       -- Per piece: Meesho prices are per item; Amazon and Flipkart prices cover the whole line.
       priced AS (
         SELECT platform, firm, TRIM(sku) AS sku, price / CASE WHEN platform <> 'Meesho' AND qty > 1 THEN qty ELSE 1 END AS price,
           ROW_NUMBER() OVER (PARTITION BY platform, firm, TRIM(sku) COLLATE NOCASE ORDER BY ${NEWEST_ORDER}) AS n
         FROM orders WHERE price > 0 AND TRIM(COALESCE(sku, '')) <> ''
       )
       SELECT s.platform, s.firm, s.sku, s.product, s.orders,
         ROUND(COALESCE(p.price, ${INVENTORY_PRICE("s")}), 2) AS price, m.master_code AS master,
         (SELECT i.url FROM orders o JOIN order_images i ON i.firm = o.firm AND i.sub_order_id = o.sub_order_id
           WHERE o.platform = s.platform AND o.firm = s.firm AND TRIM(o.sku) = s.sku COLLATE NOCASE LIMIT 1) AS image
       FROM seen s LEFT JOIN sku_map m ON m.platform = s.platform AND m.firm = s.firm AND m.sku = s.sku
       LEFT JOIN priced p ON p.n = 1 AND p.platform = s.platform AND p.firm = s.firm AND p.sku = s.sku COLLATE NOCASE
       UNION ALL
       SELECT m.platform, m.firm, m.sku, NULL, 0, ${INVENTORY_PRICE("m")}, m.master_code, NULL FROM sku_map m
       WHERE NOT EXISTS (SELECT 1 FROM seen s WHERE s.platform = m.platform AND s.firm = m.firm AND s.sku = m.sku COLLATE NOCASE)
       ORDER BY orders DESC, sku`,
    ).all<Listed>(),
  ]);
  const key = skuKey;
  const own = new Map(typed.map((t) => [key(t), t.price]));
  const findListing = listingFinder(listingRows);
  const auto = new Map(autoRows.map((a) => [key(a), a]));
  const skus = seen.map((s) => {
    const listing = findListing(s);
    return { ...s, listingId: listing?.id ?? null, listingTyped: listing?.typed ?? false };
  });
  const { byHand, guess } = matcherFor(skus, masters, products, auto);
  const better = new Map<string, Guess>();
  doubtfulLinks(byHand.map((s) => ({ ...s, master: s.master! })), guess).forEach((g, i) => { if (g) better.set(key(byHand[i]!), g); });
  return {
    /** New seller SKUs with a sure match are linked by themselves. */
    autolink: autoOn,
    products,
    masters: masters.map((m) => ({
      ...m,
      product: products.find((p) => p.id === m.productId) ?? null,
      effectiveCost: masterCost(masters, products, m.code),
      skus: skus.filter((s) => s.master?.toUpperCase() === m.code.toUpperCase()).length,
    })),
    skus: skus.map((s) => ({
      ...s,
      price: own.get(key(s)) ?? s.price ?? null,
      /** The price from orders or inventory, and whether a typed one replaces it. */
      seenPrice: s.price ?? null,
      typed: own.has(key(s)),
      /** For a SKU not linked: the guess, why, and whether it was unlinked by hand. */
      guess: s.master ? null : guess(s),
      undone: !s.master && auto.get(key(s))?.state === "undone",
      /** Set when it was linked by itself: why, and when. */
      auto: linkedByItself(s, auto) && { why: auto.get(key(s))!.why, at: auto.get(key(s))!.at },
      /** For a linked SKU that looks wrongly linked, the master it fits better; not once the link was said to be right. */
      better: auto.get(key(s))?.state === "kept" && auto.get(key(s))!.master_code.toUpperCase() === s.master?.toUpperCase() ? null : better.get(key(s)) ?? null,
    })),
  };
}

const SET_MAP = `INSERT INTO sku_map (platform, firm, sku, master_code) VALUES (?, ?, ?, ?)
  ON CONFLICT (platform, firm, sku) DO UPDATE SET master_code = excluded.master_code`;

/**
 * Links the SKUs seen on orders that have no master SKU and a sure match. One
 * unlinked by hand is left alone, and a link made meanwhile is never replaced.
 */
export async function autoLinkSkus(db: D1Database, now = new Date()): Promise<{ linked: number }> {
  if (!(await getSkuAutolink(db))) return { linked: 0 };
  const waiting = await db.prepare(
    `SELECT 1 FROM orders o WHERE TRIM(COALESCE(o.sku, '')) <> ''
       AND NOT EXISTS (SELECT 1 FROM sku_map m WHERE m.platform = o.platform AND m.firm = o.firm AND m.sku = TRIM(o.sku))
       AND NOT EXISTS (SELECT 1 FROM sku_autolink a WHERE a.platform = o.platform AND a.firm = o.firm AND a.sku = TRIM(o.sku) AND a.state = 'undone') LIMIT 1`,
  ).first();
  if (!waiting) return { linked: 0 };
  const { skus } = await skuOverview(db);
  const sure = skus.filter((s) => !s.master && !s.undone && s.guess?.sure);
  const at = now.toISOString();
  for (let i = 0; i < sure.length; i += 50) {
    await db.batch(sure.slice(i, i + 50).flatMap((s) => {
      const id = [s.platform, s.firm, s.sku] as const;
      return [
        db.prepare(`INSERT INTO sku_autolink (platform, firm, sku, master_code, state, why, at) SELECT ?1, ?2, ?3, ?4, 'linked', ?5, ?6
          WHERE NOT EXISTS (SELECT 1 FROM sku_map WHERE platform = ?1 AND firm = ?2 AND sku = ?3)
            AND EXISTS (SELECT 1 FROM sku_master WHERE code = ?4)
          ON CONFLICT (platform, firm, sku) DO UPDATE SET master_code = excluded.master_code, state = 'linked', why = excluded.why, at = excluded.at
            WHERE sku_autolink.state <> 'undone'`).bind(...id, s.guess!.code, s.guess!.why, at),
        db.prepare(`INSERT INTO sku_map (platform, firm, sku, master_code)
          SELECT platform, firm, sku, master_code FROM sku_autolink WHERE platform = ? AND firm = ? AND sku = ? AND state = 'linked' AND at = ?
          ON CONFLICT (platform, firm, sku) DO NOTHING`).bind(...id, at),
      ];
    }));
  }
  return { linked: sure.length };
}

/** Says the present link of these seller SKUs is right, so they are no longer listed as looking wrong. */
export async function keepLinks(db: D1Database, input: { items?: { platform?: string; firm?: string; sku?: string }[] }) {
  const items = Array.isArray(input.items) ? input.items : [];
  if (!items.length || items.length > 500) throw new UserError("Pick between 1 and 500 SKUs.");
  const at = new Date().toISOString();
  await db.batch(items.map((i) => db.prepare(`INSERT INTO sku_autolink (platform, firm, sku, master_code, state, at)
    SELECT platform, firm, sku, master_code, 'kept', ? FROM sku_map WHERE platform = ? AND firm = ? AND sku = ?
    ON CONFLICT (platform, firm, sku) DO UPDATE SET master_code = excluded.master_code, state = 'kept', why = '', at = excluded.at`)
    .bind(at, text(i.platform), text(i.firm), text(i.sku))));
  return { kept: items.length };
}

/** Maps seller-site SKUs to a master SKU; no code removes their mapping, and they are then never linked by themselves. */
export async function mapSkus(db: D1Database, input: { items?: { platform?: string; firm?: string; sku?: string }[]; code?: string | null }) {
  const items = Array.isArray(input.items) ? input.items : [];
  if (!items.length || items.length > 500) throw new UserError("Pick between 1 and 500 SKUs.");
  if (items.some((i) => !text(i.platform) || !text(i.firm) || !text(i.sku))) throw new UserError("Each SKU needs its platform and firm.");
  let code: string | null = null;
  if (text(input.code)) {
    const found = await db.prepare("SELECT code FROM sku_master WHERE code = ?").bind(text(input.code)).first<{ code: string }>();
    if (!found) throw new UserError(`There is no master SKU ${text(input.code)}. Add it first.`);
    code = found.code;
  }
  const at = new Date().toISOString();
  await db.batch(items.flatMap((i) => {
    const id = [text(i.platform), text(i.firm), text(i.sku)] as const;
    return code
      ? [db.prepare(SET_MAP).bind(...id, code), db.prepare("DELETE FROM sku_autolink WHERE platform = ? AND firm = ? AND sku = ?").bind(...id)]
      : [
        db.prepare(`INSERT INTO sku_autolink (platform, firm, sku, master_code, state, at)
          SELECT platform, firm, sku, master_code, 'undone', ? FROM sku_map WHERE platform = ? AND firm = ? AND sku = ?
          ON CONFLICT (platform, firm, sku) DO UPDATE SET master_code = excluded.master_code, state = 'undone', why = '', at = excluded.at`).bind(at, ...id),
        db.prepare("DELETE FROM sku_map WHERE platform = ? AND firm = ? AND sku = ?").bind(...id),
      ];
  }));
  return { changed: items.length };
}

const UPSERT_MASTER = `INSERT INTO sku_master (code, product_id, colour, type, components, cost) VALUES (?, ?, ?, ?, ?, ?)
  ON CONFLICT (code) DO UPDATE SET product_id = excluded.product_id, colour = excluded.colour,
    type = excluded.type, components = excluded.components, cost = excluded.cost`;

const sameProduct = (a: { name: string; variety: string }, b: { name: string; variety: string }) =>
  norm(a.name) === norm(b.name) && norm(a.variety) === norm(b.variety);

/**
 * Adds a master SKU, or replaces the one with that code. With oldCode it
 * renames that master SKU: its seller SKUs and the combos using it follow.
 */
export async function saveMaster(db: D1Database, input: Record<string, unknown>) {
  const code = text(input.code).toUpperCase();
  const name = text(input.product);
  if (!code || !name) throw new UserError("Enter a master SKU code and a product name.");
  const variety = text(input.variety);
  const components = parseComponents(text(input.components));
  const { products, masters } = await readMaster(db);
  const old = text(input.oldCode).toUpperCase();
  const renaming = Boolean(old) && old !== code;
  if (old && !masters.some((m) => m.code.toUpperCase() === old)) throw new UserError(`Master SKU ${old} no longer exists.`);
  if (renaming && masters.some((m) => m.code.toUpperCase() === code)) throw new UserError(`Master SKU ${code} already exists.`);
  const known = (c: string) => masters.some((m) => m.code.toUpperCase() === c && m.code.toUpperCase() !== old);
  const unknown = components.find((c) => c.code === code || c.code === old || !known(c.code));
  if (unknown) throw new UserError(`Combo part ${unknown.code} is not another master SKU.`);
  const held = products.find((p) => sameProduct(p, { name, variety }));
  // Only a product created here takes this; an existing one keeps its cost.
  const productCost = cost(input.productCost);
  const id = held?.id ?? products.reduce((a, p) => Math.max(a, p.id), 0) + 1;
  const statements = [
    ...(held ? [] : [db.prepare("INSERT INTO sku_product (id, name, variety, cost) VALUES (?, ?, ?, ?)").bind(id, name, variety, productCost)]),
    ...(renaming ? [db.prepare("DELETE FROM sku_master WHERE code = ?").bind(old)] : []),
    db.prepare(UPSERT_MASTER).bind(code, id, text(input.colour), components.length ? "combo" : "single", JSON.stringify(components), cost(input.cost)),
  ];
  if (renaming) {
    statements.push(db.prepare("UPDATE sku_map SET master_code = ? WHERE master_code = ?").bind(code, old));
    statements.push(db.prepare("UPDATE sku_autolink SET master_code = ? WHERE master_code = ?").bind(code, old));
    for (const m of masters) {
      if (!m.components.some((c) => c.code.toUpperCase() === old)) continue;
      const parts = m.components.map((c) => (c.code.toUpperCase() === old ? { ...c, code } : c));
      statements.push(db.prepare("UPDATE sku_master SET components = ? WHERE code = ?").bind(JSON.stringify(parts), m.code));
    }
  }
  await db.batch(statements);
  return { code, renamed: renaming ? old : null };
}

/* Spreadsheet import: master SKUs, or seller SKU links, checked before saving. */

export interface CsvChange {
  field: string;
  from: string;
  to: string;
}
export interface CsvRow {
  /** Line in the file, counting the heading as 1. */
  line: number;
  key: string;
  status: "new" | "changed" | "same" | "error";
  changes: CsvChange[];
  message?: string;
}
export type CsvKind = "masters" | "links";

const head = (h: string) => h.toLowerCase().replace(/[^a-z]/g, "");
// Heading → field; several spellings each, including the older mapping sheet's.
const MASTER_COLS: Record<string, string> = {
  mastersku: "code", code: "code", product: "product", productname: "product", variety: "variety", category: "category",
  colour: "colour", color: "colour", comboparts: "components", components: "components", owncost: "cost", cost: "cost",
  productcost: "productCost",
};
const LINK_COLS: Record<string, string> = {
  platform: "platform", firm: "firm", sellersku: "sku", sku: "sku", mastersku: "master", sellingprice: "price",
};

/** Which file this is, from its headings: seller SKU links name a platform; master SKUs a product. */
export function csvKind(heading: string[]): CsvKind | null {
  const h = heading.map(head);
  if (h.includes("platform") && (h.includes("sellersku") || h.includes("sku"))) return "links";
  if (h.includes("mastersku") && (h.includes("product") || h.includes("productname"))) return "masters";
  return null;
}

function columns(heading: string[], names: Record<string, string>) {
  const at: Record<string, number> = {};
  heading.forEach((h, i) => {
    const f = names[head(h)];
    if (f && at[f] === undefined) at[f] = i;
  });
  return (row: string[], f: string) => (at[f] === undefined ? "" : text(row[at[f]!]).replace(/^'(?=[=+\-@])/, ""));
}

const shown = (v: unknown) => (v === null || v === undefined || v === "" ? "blank" : String(v));
const money = (v: number | null) => (v === null ? "none" : `₹${v}`);

interface MasterPlan {
  rows: CsvRow[];
  /** What to save, in order: new products first. */
  products: { id: number; name: string; variety: string; category: string; cost: number | null; isNew: boolean }[];
  masters: { code: string; productId: number; colour: string; type: string; components: Component[]; cost: number | null }[];
}

/** Works out what a master SKU sheet changes. Blank cells keep what is saved; nothing is removed. */
export function planMasters(table: string[][], products: Product[], masters: Master[]): MasterPlan {
  const get = columns(table[0] ?? [], MASTER_COLS);
  const plan: MasterPlan = { rows: [], products: [], masters: [] };
  const prods = products.map((p) => ({ ...p, isNew: false, touched: false }));
  let nextId = products.reduce((a, p) => Math.max(a, p.id), 0);
  const seen = new Set<string>();
  const fileCodes = new Set(table.slice(1).map((r) => get(r, "code").toUpperCase()).filter(Boolean));
  table.slice(1).forEach((r, i) => {
    const line = i + 2;
    if (r.every((v) => !text(v))) return;
    const code = get(r, "code").toUpperCase();
    const row: CsvRow = { line, key: code, status: "same", changes: [] };
    plan.rows.push(row);
    const fail = (message: string) => { row.status = "error"; row.message = message; };
    if (!code) return fail("No master SKU code.");
    if (seen.has(code)) return fail(`${code} is in the file twice; only the first row is used.`);
    seen.add(code);
    const held = masters.find((m) => m.code.toUpperCase() === code);
    const heldProduct = held ? prods.find((p) => p.id === held.productId) : undefined;
    const name = get(r, "product") || heldProduct?.name || "";
    if (!name) return fail("A new master SKU needs a product name.");
    const variety = get(r, "variety") || (heldProduct && sameProduct(heldProduct, { name, variety: heldProduct.variety }) ? heldProduct.variety : "");
    let ownCost: number | null, productCost: number | null;
    try {
      ownCost = get(r, "cost") ? cost(get(r, "cost")) : held?.cost ?? null;
      productCost = get(r, "productCost") ? cost(get(r, "productCost")) : null;
    } catch {
      return fail(`A cost must be a number, 0 or more ("${get(r, "cost") || get(r, "productCost")}").`);
    }
    const partsText = get(r, "components");
    const parts = partsText ? parseComponents(partsText) : held?.components ?? [];
    const badPart = parts.find((c) => c.code === code || !(fileCodes.has(c.code) || masters.some((m) => m.code.toUpperCase() === c.code)));
    if (badPart) return fail(`Combo part ${badPart.code} is not another master SKU.`);
    let product = prods.find((p) => sameProduct(p, { name, variety }));
    if (!product) {
      product = { id: ++nextId, name, variety, category: "", cost: null, isNew: true, touched: true };
      prods.push(product);
      row.changes.push({ field: "Product", from: heldProduct ? productLabel(heldProduct) : "", to: `${productLabel(product)} (new product)` });
    } else if (heldProduct && product.id !== heldProduct.id) {
      row.changes.push({ field: "Product", from: productLabel(heldProduct), to: productLabel(product) });
    }
    const category = get(r, "category");
    if (category && category !== product.category) {
      if (!product.isNew) row.changes.push({ field: "Category", from: shown(product.category), to: category });
      product.category = category;
      product.touched = true;
    }
    if (productCost !== null && productCost !== product.cost) {
      if (!product.isNew) row.changes.push({ field: "Product cost", from: money(product.cost), to: money(productCost) });
      product.cost = productCost;
      product.touched = true;
    }
    const colour = get(r, "colour") || held?.colour || "";
    if (held) {
      if (colour !== held.colour) row.changes.push({ field: "Colour", from: shown(held.colour), to: shown(colour) });
      const was = partsLabel(held.components), now = partsLabel(parts);
      if (was !== now) row.changes.push({ field: "Combo parts", from: shown(was), to: shown(now) });
      if (ownCost !== held.cost) row.changes.push({ field: "Own cost", from: money(held.cost), to: money(ownCost) });
    }
    if (!held) {
      row.status = "new";
      row.changes = [{ field: "New", from: "", to: [productLabel(product), colour, parts.length ? `combo of ${partsLabel(parts)}` : "", ownCost === null ? "" : `₹${ownCost}`].filter(Boolean).join(" · ") }];
    } else if (row.changes.length) row.status = "changed";
    if (row.status !== "same") {
      plan.masters.push({ code, productId: product.id, colour, type: parts.length ? "combo" : "single", components: parts, cost: ownCost });
    }
  });
  plan.products = prods.filter((p) => p.touched).map(({ touched, ...p }) => p);
  return plan;
}
const productLabel = (p: { name: string; variety: string }) => [p.name, p.variety].filter(Boolean).join(" · ");
const partsLabel = (parts: Component[]) => parts.map((c) => (c.qty > 1 ? `${c.qty}x ` : "") + c.code).join(" + ");

export interface LinkTarget {
  platform: string;
  firm: string;
  sku: string;
  master: string | null;
  price: number | null;
}
interface LinkPlan {
  rows: CsvRow[];
  links: { platform: string; firm: string; sku: string; master: string }[];
  prices: { platform: string; firm: string; sku: string; price: number }[];
}

/** Works out what a seller SKU sheet changes: links to master SKUs, and typed selling prices. */
export function planLinks(table: string[][], skus: LinkTarget[], masters: Master[], firms: string[]): LinkPlan {
  const get = columns(table[0] ?? [], LINK_COLS);
  const plan: LinkPlan = { rows: [], links: [], prices: [] };
  const seen = new Set<string>();
  table.slice(1).forEach((r, i) => {
    if (r.every((v) => !text(v))) return;
    const sku = get(r, "sku");
    const row: CsvRow = { line: i + 2, key: sku, status: "same", changes: [] };
    plan.rows.push(row);
    const fail = (message: string) => { row.status = "error"; row.message = message; };
    const platform = SITES.find((x) => norm(x.platform) === norm(get(r, "platform")))?.platform;
    const firm = firms.find((f) => norm(f) === norm(get(r, "firm")));
    if (!sku) return fail("No seller SKU.");
    if (!platform) return fail(`Unknown platform "${get(r, "platform")}".`);
    if (!firm) return fail(`Unknown firm "${get(r, "firm")}".`);
    const k = `${platform}\n${firm}\n${sku.toLowerCase()}`;
    if (seen.has(k)) return fail("This seller SKU is in the file twice; only the first row is used.");
    seen.add(k);
    row.key = `${sku} · ${platform} · ${firm}`;
    const held = skus.find((s) => s.platform === platform && s.firm === firm && s.sku.toLowerCase() === sku.toLowerCase());
    const masterText = get(r, "master");
    let master: string | null = null;
    if (masterText) {
      master = masters.find((m) => m.code.toUpperCase() === masterText.toUpperCase())?.code ?? null;
      if (!master) return fail(`There is no master SKU ${masterText.toUpperCase()}. Add it first, or import the master SKU sheet.`);
    }
    const priceText = get(r, "price").replace(/[₹,\s]/g, "");
    let price: number | null = null;
    if (priceText) {
      price = Number(priceText);
      if (!(Number.isFinite(price) && price > 0)) return fail(`Selling price "${get(r, "price")}" is not a number above 0.`);
    }
    const name = held?.sku ?? sku;
    if (master && master.toUpperCase() !== (held?.master ?? "").toUpperCase()) {
      row.changes.push({ field: "Master SKU", from: held?.master ?? "not linked", to: master });
      plan.links.push({ platform, firm, sku: name, master });
    }
    if (price !== null && price !== (held?.price ?? null)) {
      row.changes.push({ field: "Selling price", from: held?.price == null ? "none" : `₹${held.price}`, to: `₹${price}` });
      plan.prices.push({ platform, firm, sku: name, price });
    }
    if (row.changes.length) row.status = held?.master || !master ? "changed" : "new";
  });
  return plan;
}

const SET_PRICE = `INSERT INTO sku_price (platform, firm, sku, price) VALUES (?, ?, ?, ?)
  ON CONFLICT (platform, firm, sku) DO UPDATE SET price = excluded.price`;

/** Checks a sheet (apply false) or saves it (apply true). Rows that can't be read are always skipped. */
export async function importSheet(db: D1Database, input: { rows?: unknown; apply?: unknown }) {
  const table = Array.isArray(input.rows) ? (input.rows as unknown[]).map((r) => (Array.isArray(r) ? r.map(text) : [])) : [];
  if (table.length < 2) throw new UserError("The file has no rows under its headings.");
  if (table.length > 5001) throw new UserError("Import up to 5,000 rows at a time.");
  const kind = csvKind(table[0]!);
  if (!kind) throw new UserError("Use a file from Export: it needs a Master SKU and Product column, or Platform, Firm and Seller SKU columns.");
  const statements: D1PreparedStatement[] = [];
  let rows: CsvRow[];
  if (kind === "masters") {
    const { products, masters } = await readMaster(db);
    const plan = planMasters(table, products, masters);
    rows = plan.rows;
    for (const p of plan.products) {
      statements.push(db.prepare(`INSERT INTO sku_product (id, name, category, variety, cost) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (id) DO UPDATE SET name = excluded.name, category = excluded.category, variety = excluded.variety, cost = excluded.cost`)
        .bind(p.id, p.name, p.category, p.variety, p.cost));
    }
    for (const m of plan.masters) {
      statements.push(db.prepare(UPSERT_MASTER).bind(m.code, m.productId, m.colour, m.type, JSON.stringify(m.components), m.cost));
    }
  } else {
    const [overview, firms] = await Promise.all([skuOverview(db), listFirms(db)]);
    const plan = planLinks(table, overview.skus, overview.masters, firms.map((f) => f.name));
    rows = plan.rows;
    for (const l of plan.links) {
      statements.push(db.prepare(SET_MAP).bind(l.platform, l.firm, l.sku, l.master));
      statements.push(db.prepare("DELETE FROM sku_autolink WHERE platform = ? AND firm = ? AND sku = ?").bind(l.platform, l.firm, l.sku));
    }
    for (const p of plan.prices) statements.push(db.prepare(SET_PRICE).bind(p.platform, p.firm, p.sku, p.price));
  }
  const saved = input.apply === true && statements.length > 0;
  for (let i = 0; saved && i < statements.length; i += 200) await db.batch(statements.slice(i, i + 200));
  return { kind, rows, saved };
}

/** Adds a product (no id), or changes the one with that id. */
export async function saveProduct(db: D1Database, input: Record<string, unknown>) {
  const name = text(input.name);
  if (!name) throw new UserError("Enter a product name.");
  const product = { name, category: text(input.category), variety: text(input.variety) };
  const { products } = await readMaster(db);
  const given = Number(input.id) || null;
  if (given && !products.some((p) => p.id === given)) throw new UserError("That product no longer exists.");
  if (products.some((p) => p.id !== given && sameProduct(p, product))) throw new UserError(`There is already a product ${name}.`);
  const id = given ?? products.reduce((a, p) => Math.max(a, p.id), 0) + 1;
  await db
    .prepare(`INSERT INTO sku_product (id, name, category, variety, cost) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET name = excluded.name, category = excluded.category, variety = excluded.variety, cost = excluded.cost`)
    .bind(id, product.name, product.category, product.variety, cost(input.cost))
    .run();
  return { id };
}

export async function deleteProduct(db: D1Database, input: { id?: unknown }) {
  const id = Number(input.id);
  const { masters } = await readMaster(db);
  if (masters.some((m) => m.productId === id)) throw new UserError("Delete this product's master SKUs first.");
  await db.prepare("DELETE FROM sku_product WHERE id = ?").bind(id).run();
  return { id };
}

/** Deletes a master SKU; the seller-site SKUs mapped to it become unmapped. */
export async function deleteMaster(db: D1Database, input: { code?: unknown }) {
  const code = text(input.code).toUpperCase();
  const { masters } = await readMaster(db);
  const used = masters.filter((m) => m.components.some((c) => c.code.toUpperCase() === code));
  if (used.length) throw new UserError(`${code} is a part of ${used.map((m) => m.code).join(", ")}. Change those first.`);
  await db.batch([
    db.prepare("DELETE FROM sku_map WHERE master_code = ?").bind(code),
    db.prepare("DELETE FROM sku_autolink WHERE master_code = ?").bind(code),
    db.prepare("DELETE FROM sku_master WHERE code = ?").bind(code),
  ]);
  return { code };
}

/** Sets a seller-site SKU's own selling price; no price goes back to the one from orders. */
export async function setPrice(db: D1Database, input: { platform?: unknown; firm?: unknown; sku?: unknown; price?: unknown }) {
  const where = [text(input.platform), text(input.firm), text(input.sku)] as const;
  if (where.some((v) => !v)) throw new UserError("Each SKU needs its platform and firm.");
  const price = text(input.price) === "" ? null : Number(input.price);
  if (price !== null && !(Number.isFinite(price) && price > 0)) throw new UserError("A selling price must be a number above 0.");
  await (price === null
    ? db.prepare("DELETE FROM sku_price WHERE platform = ? AND firm = ? AND sku = ?").bind(...where)
    : db.prepare(`INSERT INTO sku_price (platform, firm, sku, price) VALUES (?, ?, ?, ?)
        ON CONFLICT (platform, firm, sku) DO UPDATE SET price = excluded.price`).bind(...where, price)
  ).run();
  return { price };
}

/**
 * Imports a master saved by meesho-pnl (its /api/master). What the file holds
 * replaces the same product, master SKU or mapping here; nothing is removed.
 */
export async function importMaster(db: D1Database, file: any) {
  if (![file?.products, file?.masters, file?.skus].every(Array.isArray)) throw new UserError("That is not a meesho-pnl SKU master file.");
  const held = (await readMaster(db)).products;
  const firms = (await listFirms(db)).map((f) => f.name);
  const statements: D1PreparedStatement[] = [];
  const ids = new Map<number, number>(); // product id in the file → here
  let next = held.reduce((a, p) => Math.max(a, p.id), 0);
  for (const p of file.products) {
    const product = { name: text(p.name), category: text(p.category), variety: text(p.variety) };
    const id = held.find((x) => sameProduct(x, product))?.id ?? ++next;
    ids.set(p.id, id);
    statements.push(
      db.prepare(`INSERT INTO sku_product (id, name, category, variety, cost) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (id) DO UPDATE SET name = excluded.name, category = excluded.category, variety = excluded.variety, cost = excluded.cost`)
        .bind(id, product.name, product.category, product.variety, cost(p.cost)),
    );
  }
  const codes = new Set<string>();
  for (const m of file.masters) {
    const code = text(m.code).toUpperCase();
    const productId = ids.get(m.productId);
    if (!code || productId === undefined) throw new UserError(`Master SKU ${code || "(no code)"} has no product in the file.`);
    codes.add(code);
    statements.push(db.prepare(UPSERT_MASTER).bind(code, productId, text(m.colour), m.type === "combo" ? "combo" : "single", JSON.stringify(m.components ?? []), cost(m.cost)));
  }
  let mapped = 0;
  const skipped = new Set<string>();
  for (const s of file.skus) {
    const code = text(s.master).toUpperCase();
    if (!code || !codes.has(code) || !text(s.sku)) continue;
    const platform = SITES.find((x) => norm(x.platform) === norm(s.marketplace))?.platform;
    const firm = firmForAccount(text(s.account), firms);
    if (!platform || !firm) {
      skipped.add(`${text(s.marketplace)} / ${text(s.account)}`);
      continue;
    }
    statements.push(db.prepare(SET_MAP).bind(platform, firm, text(s.sku), code));
    mapped++;
  }
  if (statements.length) await db.batch(statements);
  return { products: file.products.length, masters: codes.size, mapped, skipped: [...skipped] };
}
