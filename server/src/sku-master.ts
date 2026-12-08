import { listFirms } from "./config.js";
import { UserError } from "./errors.js";
import { SITES } from "./sites.js";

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

/** The likeliest master for an unmapped SKU, or null. Only ever offered, never applied by itself. */
export function suggest(s: Listed, all: Listed[], masters: Master[], products: Product[]): string | null {
  const same = all.find((x) => x.master && norm(x.sku) === norm(s.sku));
  if (same) return same.master;
  const words = (v: string) => v.toLowerCase().match(/[a-z]{3,}/g) ?? [];
  const have = new Set(words(`${s.sku} ${s.product ?? ""}`.replace(/_/g, " ")));
  const hits = masters.filter((m) => {
    const p = products.find((x) => x.id === m.productId);
    const need = words(`${p?.name ?? ""} ${p?.variety ?? ""} ${m.colour}`);
    return need.length > 0 && need.every((w) => have.has(w)) && (m.type === "combo") === /couple|combo/i.test(`${s.sku} ${s.product ?? ""}`);
  });
  // Two candidates is no suggestion: a wrong one costs more than none.
  return hits.length === 1 ? hits[0]!.code : null;
}

async function readMaster(db: D1Database) {
  const [{ results: products }, { results: rows }] = await Promise.all([
    db.prepare("SELECT id, name, category, variety, cost FROM sku_product ORDER BY name").all<Product>(),
    db.prepare("SELECT code, product_id AS productId, colour, type, components, cost FROM sku_master ORDER BY code")
      .all<Omit<Master, "components"> & { components: string }>(),
  ]);
  const masters: Master[] = rows.map((r) => ({ ...r, components: JSON.parse(r.components) as Component[] }));
  return { products, masters };
}

/** Everything the SKUs tab shows: the master SKUs, and every SKU seen on orders or mapped. */
export async function skuOverview(db: D1Database) {
  const [{ products, masters }, { results: typed }, { results: skus }] = await Promise.all([
    readMaster(db),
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
  const key = (s: { platform: string; firm: string; sku: string }) => `${s.platform}\n${s.firm}\n${s.sku.toLowerCase()}`;
  const own = new Map(typed.map((t) => [key(t), t.price]));
  return {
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
      suggestion: s.master ? null : suggest(s, skus, masters, products),
    })),
  };
}

const SET_MAP = `INSERT INTO sku_map (platform, firm, sku, master_code) VALUES (?, ?, ?, ?)
  ON CONFLICT (platform, firm, sku) DO UPDATE SET master_code = excluded.master_code`;

/** Maps seller-site SKUs to a master SKU; no code removes their mapping. */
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
  await db.batch(items.map((i) =>
    code
      ? db.prepare(SET_MAP).bind(text(i.platform), text(i.firm), text(i.sku), code)
      : db.prepare("DELETE FROM sku_map WHERE platform = ? AND firm = ? AND sku = ?").bind(text(i.platform), text(i.firm), text(i.sku)),
  ));
  return { changed: items.length };
}

const UPSERT_MASTER = `INSERT INTO sku_master (code, product_id, colour, type, components, cost) VALUES (?, ?, ?, ?, ?, ?)
  ON CONFLICT (code) DO UPDATE SET product_id = excluded.product_id, colour = excluded.colour,
    type = excluded.type, components = excluded.components, cost = excluded.cost`;

const sameProduct = (a: { name: string; variety: string }, b: { name: string; variety: string }) =>
  norm(a.name) === norm(b.name) && norm(a.variety) === norm(b.variety);

/** Adds a master SKU, or replaces the one with that code. */
export async function saveMaster(db: D1Database, input: Record<string, unknown>) {
  const code = text(input.code).toUpperCase();
  const name = text(input.product);
  if (!code || !name) throw new UserError("Enter a master SKU code and a product name.");
  const variety = text(input.variety);
  const components = parseComponents(text(input.components));
  const { products, masters } = await readMaster(db);
  const unknown = components.find((c) => c.code === code || !masters.some((m) => m.code.toUpperCase() === c.code));
  if (unknown) throw new UserError(`Combo part ${unknown.code} is not another master SKU.`);
  const held = products.find((p) => sameProduct(p, { name, variety }));
  // Only a product created here takes this; an existing one keeps its cost.
  const productCost = cost(input.productCost);
  const id = held?.id ?? products.reduce((a, p) => Math.max(a, p.id), 0) + 1;
  await db.batch([
    ...(held ? [] : [db.prepare("INSERT INTO sku_product (id, name, variety, cost) VALUES (?, ?, ?, ?)").bind(id, name, variety, productCost)]),
    db.prepare(UPSERT_MASTER).bind(code, id, text(input.colour), components.length ? "combo" : "single", JSON.stringify(components), cost(input.cost)),
  ]);
  return { code };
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
