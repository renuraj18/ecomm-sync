import { emptyOrder, mergeOrder } from "./merge.js";
import type { OrderPatch, OrderRow, PricePatch } from "./types.js";

const nowIso = () => new Date().toISOString();

export async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export interface Device {
  id: string;
  firm: string;
  label: string;
}

export async function findDevice(db: D1Database, key: string): Promise<Device | null> {
  const hash = await sha256Hex(key);
  const row = await db
    .prepare("SELECT id, firm, label FROM devices WHERE key_hash = ? AND revoked_at IS NULL")
    .bind(hash)
    .first<Device>();
  if (row) {
    await db.prepare("UPDATE devices SET last_seen_at = ? WHERE id = ?").bind(nowIso(), row.id).run();
  }
  return row ?? null;
}

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function randomCode(length: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
}

/** Adds a device and returns a one-time pairing code, valid for 30 minutes. */
export async function createDevice(
  db: D1Database,
  firm: string,
  label: string,
): Promise<{ id: string; pairCode: string; expiresAt: string }> {
  const raw = randomCode(10);
  const pairCode = `${raw.slice(0, 5)}-${raw.slice(5)}`;
  const id = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + 30 * 60_000).toISOString();
  await db
    .prepare(
      "INSERT INTO devices (id, firm, label, pair_code_hash, pair_expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(id, firm, label, await sha256Hex(raw), expiresAt, nowIso())
    .run();
  return { id, pairCode, expiresAt };
}

/** A new pairing code for an existing device (its old key stops working once the code is used). */
export async function renewPairCode(db: D1Database, id: string): Promise<{ pairCode: string; expiresAt: string } | null> {
  const raw = randomCode(10);
  const expiresAt = new Date(Date.now() + 30 * 60_000).toISOString();
  const res = await db
    .prepare("UPDATE devices SET pair_code_hash = ?, pair_expires_at = ?, revoked_at = NULL WHERE id = ?")
    .bind(await sha256Hex(raw), expiresAt, id)
    .run();
  return res.meta.changes ? { pairCode: `${raw.slice(0, 5)}-${raw.slice(5)}`, expiresAt } : null;
}

/** Trades a pairing code for a device key. The code works once. */
export async function pairDevice(db: D1Database, code: string): Promise<{ key: string; device: Device } | null> {
  const raw = code.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (raw.length !== 10) return null;
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  const key = `sdk_${[...bytes].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
  const row = await db
    .prepare(
      `UPDATE devices SET key_hash = ?, pair_code_hash = NULL, pair_expires_at = NULL, paired_at = ?, last_seen_at = ?,
         report = NULL, command = NULL, command_id = NULL, command_at = NULL
       WHERE pair_code_hash = ? AND pair_expires_at > ? AND revoked_at IS NULL
       RETURNING id, firm, label`,
    )
    .bind(await sha256Hex(key), nowIso(), nowIso(), await sha256Hex(raw), nowIso())
    .first<Device>();
  return row ? { key, device: row } : null;
}

/** Stores a raw capture once. Returns false when the same response was already stored. */
export async function storeCapture(
  db: D1Database,
  c: { firm: string; deviceId: string; pageUrl: string; apiUrl: string; body: string; hash: string },
): Promise<number | null> {
  const res = await db
    .prepare(
      `INSERT INTO captures (firm, device_id, page_url, api_url, body_hash, body, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (firm, body_hash) DO NOTHING RETURNING id`,
    )
    .bind(c.firm, c.deviceId, c.pageUrl, c.apiUrl, c.hash, c.body, nowIso())
    .first<{ id: number }>();
  return res?.id ?? null;
}

interface DbOrder {
  platform: OrderRow["platform"];
  firm: string;
  sub_order_id: string;
  sku: string | null;
  product: string | null;
  size: string | null;
  qty: number | null;
  price: number | null;
  order_date: string | null;
  dispatch_date: string | null;
  status: string | null;
  status_rank: number;
  courier: string | null;
  awb: string | null;
  ad_order: number;
  breaching: number;
  delivery_status: string | null;
  return_type: string | null;
  courier_return_charge: number | null;
  customer_return_charge: number | null;
  claim_raised: string | null;
  claim_status: string | null;
  claim_date: string | null;
  sheet_notes: string | null;
}

function fromDb(r: DbOrder): OrderRow {
  return {
    platform: r.platform,
    firm: r.firm,
    subOrderId: r.sub_order_id,
    sku: r.sku,
    product: r.product,
    size: r.size,
    qty: r.qty,
    price: r.price,
    orderDate: r.order_date,
    dispatchDate: r.dispatch_date,
    status: r.status,
    statusRank: r.status_rank,
    courier: r.courier,
    awb: r.awb,
    adOrder: r.ad_order === 1,
    breaching: r.breaching === 1,
    deliveryStatus: r.delivery_status,
    returnType: r.return_type,
    courierReturnCharge: r.courier_return_charge,
    customerReturnCharge: r.customer_return_charge,
    claimRaised: r.claim_raised,
    claimStatus: r.claim_status,
    claimDate: r.claim_date,
    sheetNotes: r.sheet_notes,
  };
}

function upsertStatement(db: D1Database, o: OrderRow): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO orders (firm, sub_order_id, sku, product, size, qty, price, order_date, dispatch_date,
         status, status_rank, courier, awb, ad_order, breaching, delivery_status, return_type,
         courier_return_charge, customer_return_charge, claim_raised, claim_status, claim_date, dirty, sheet_notes, updated_at, platform, cancelled_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?,
         CASE WHEN ?10 = 'Cancelled' THEN ?24 END)
       ON CONFLICT (firm, sub_order_id) DO UPDATE SET
         sku = excluded.sku, product = excluded.product, size = excluded.size, qty = excluded.qty,
         price = excluded.price, order_date = excluded.order_date, dispatch_date = excluded.dispatch_date,
         status = excluded.status, status_rank = excluded.status_rank, courier = excluded.courier,
         awb = excluded.awb, ad_order = excluded.ad_order, breaching = excluded.breaching,
         delivery_status = excluded.delivery_status, return_type = excluded.return_type,
         courier_return_charge = excluded.courier_return_charge,
         customer_return_charge = excluded.customer_return_charge,
         claim_raised = excluded.claim_raised, claim_status = excluded.claim_status,
         claim_date = excluded.claim_date,
         dirty = 1, updated_at = excluded.updated_at,
         cancelled_at = CASE WHEN excluded.status = 'Cancelled' THEN COALESCE(orders.cancelled_at, excluded.updated_at) ELSE NULL END,
         shipped_at = CASE WHEN excluded.status = 'Shipped' THEN COALESCE(orders.shipped_at, excluded.updated_at) ELSE NULL END`,
    )
    .bind(
      o.firm,
      o.subOrderId,
      o.sku,
      o.product,
      o.size,
      o.qty,
      o.price,
      o.orderDate,
      o.dispatchDate,
      o.status,
      o.statusRank,
      o.courier,
      o.awb,
      o.adOrder ? 1 : 0,
      o.breaching ? 1 : 0,
      o.deliveryStatus,
      o.returnType,
      o.courierReturnCharge,
      o.customerReturnCharge,
      o.claimRaised,
      o.claimStatus,
      o.claimDate,
      o.sheetNotes,
      nowIso(),
      o.platform,
    );
}

async function loadOrders(db: D1Database, firm: string, ids: string[]): Promise<Map<string, OrderRow>> {
  const out = new Map<string, OrderRow>();
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90);
    const { results } = await db
      .prepare(`SELECT * FROM orders WHERE firm = ? AND sub_order_id IN (${chunk.map(() => "?").join(",")})`)
      .bind(firm, ...chunk)
      .all<DbOrder>();
    for (const r of results) out.set(r.sub_order_id, fromDb(r));
  }
  return out;
}

/** Photos, order times and return dates are written on their own: they change nothing the sheet shows. */
async function saveExtra(
  db: D1Database,
  firm: string,
  patches: OrderPatch[],
  field: "image" | "orderTime" | "returnDate" | "returnExpected" | "returnReceived",
  table: "order_images" | "order_times" | "order_returns" | "order_expected" | "order_received",
  column: "url" | "time" | "date",
): Promise<void> {
  const values = [...new Map(patches.flatMap((p) => (p[field] ? [[p.subOrderId, p[field]!] as const] : [])))];
  const save = db.prepare(`INSERT INTO ${table} (firm, sub_order_id, ${column}) VALUES (?, ?, ?)
    ON CONFLICT (firm, sub_order_id) DO UPDATE SET ${column} = excluded.${column} WHERE ${column} <> excluded.${column}`);
  for (let i = 0; i < values.length; i += 50) {
    await db.batch(values.slice(i, i + 50).map(([id, value]) => save.bind(firm, id, value)));
  }
}

/** Other codes a label can show for an order (Flipkart's shipment id), so a scan of them finds the order. */
async function saveCodes(db: D1Database, firm: string, patches: OrderPatch[]): Promise<void> {
  const values = patches.flatMap((p) => (p.shipmentCode ? [[p.shipmentCode.toUpperCase(), p.subOrderId] as const] : []));
  const save = db.prepare(`INSERT INTO order_codes (firm, code, sub_order_id) VALUES (?, ?, ?)
    ON CONFLICT (firm, code) DO UPDATE SET sub_order_id = excluded.sub_order_id`);
  for (let i = 0; i < values.length; i += 50) {
    await db.batch(values.slice(i, i + 50).map(([code, id]) => save.bind(firm, code, id)));
  }
}

/**
 * The day each return was raised, and the time the sync first saw it. The time is kept from the first
 * sighting, so a later read never moves it.
 */
async function saveReturnDates(db: D1Database, firm: string, patches: OrderPatch[], at: string): Promise<void> {
  const values = [...new Map(patches.flatMap((p) => (p.returnDate ? [[p.subOrderId, p.returnDate] as const] : [])))];
  const save = db.prepare(`INSERT INTO order_returns (firm, sub_order_id, date, seen_at) VALUES (?, ?, ?, ?)
    ON CONFLICT (firm, sub_order_id) DO UPDATE SET date = excluded.date
    WHERE order_returns.date <> excluded.date`);
  for (let i = 0; i < values.length; i += 50) {
    await db.batch(values.slice(i, i + 50).map(([id, date]) => save.bind(firm, id, date, at)));
  }
}

/** Exchanges sent out for an order. One that was cancelled stays cancelled when an older response is read again. */
async function saveExchanges(db: D1Database, firm: string, patches: OrderPatch[]): Promise<void> {
  const save = db.prepare(`INSERT INTO order_exchanges (firm, id, sub_order_id, date, qty, cancelled) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (firm, id) DO UPDATE SET cancelled = 1 WHERE excluded.cancelled = 1 AND order_exchanges.cancelled = 0`);
  const stmts = patches.flatMap(({ subOrderId, exchange: x }) => (x ? [save.bind(firm, x.id, subOrderId, x.date, x.qty, x.cancelled ? 1 : 0)] : []));
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
}

/** An older response read again never replaces a newer one. */
async function saveClaims(db: D1Database, firm: string, patches: OrderPatch[]): Promise<void> {
  const stmts = patches.flatMap(({ subOrderId, claim: c }) =>
    c
      ? [db.prepare(
          `INSERT INTO order_claims (firm, sub_order_id, ticket, status, issue, reply, reopen_till, can_reopen, updated, amount, decided)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (firm, sub_order_id) DO UPDATE SET ticket = excluded.ticket, status = excluded.status,
             issue = excluded.issue, reply = excluded.reply, reopen_till = excluded.reopen_till,
             can_reopen = excluded.can_reopen, updated = excluded.updated,
             amount = excluded.amount, decided = excluded.decided
           WHERE excluded.updated >= order_claims.updated`,
        ).bind(firm, subOrderId, c.ticket, c.status, c.issue, c.reply, c.reopenTill, c.canReopen ? 1 : 0, c.updated, c.amount ?? null, c.decided ?? null)]
      : [],
  );
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
}

/** Merges patches into stored orders. Returns how many orders changed. */
export async function applyPatches(db: D1Database, firm: string, all: OrderPatch[]): Promise<number> {
  if (all.length === 0) return 0;
  const existing = await loadOrders(db, firm, [...new Set(all.map((p) => p.subOrderId))]);
  // An exchange can arrive in the same response as the sale it belongs to.
  const known = new Set([...existing.keys(), ...all.flatMap((p) => (p.knownOnly ? [] : [p.subOrderId]))]);
  const patches = all.filter((p) => !p.knownOnly || known.has(p.subOrderId));
  const changed = new Map<string, OrderRow>();
  for (const p of patches) {
    const current = changed.get(p.subOrderId) ?? existing.get(p.subOrderId) ?? emptyOrder(firm, p.subOrderId);
    const { row, changed: didChange } = mergeOrder(current, p);
    if (didChange || !existing.has(p.subOrderId)) changed.set(p.subOrderId, row);
  }
  const rows = [...changed.values()];
  for (let i = 0; i < rows.length; i += 50) {
    await db.batch(rows.slice(i, i + 50).map((o) => upsertStatement(db, o)));
  }
  await saveExtra(db, firm, patches, "image", "order_images", "url");
  await saveExtra(db, firm, patches, "orderTime", "order_times", "time");
  await saveReturnDates(db, firm, patches, new Date().toISOString());
  await saveCodes(db, firm, patches);
  await saveExtra(db, firm, patches, "returnExpected", "order_expected", "date");
  await saveExtra(db, firm, patches, "returnReceived", "order_received", "date");
  await saveClaims(db, firm, patches);
  await saveExchanges(db, firm, patches);
  return rows.length;
}

export async function applyPrices(db: D1Database, firm: string, prices: PricePatch[]): Promise<void> {
  if (prices.length === 0) return fillPrices(db, firm);
  const stmts = prices.map((p) =>
    db
      .prepare(
        `INSERT INTO prices (firm, sku, size, price, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (firm, sku, size) DO UPDATE SET price = excluded.price, updated_at = excluded.updated_at`,
      )
      .bind(firm, p.sku, p.size, p.price, nowIso()),
  );
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
  await fillPrices(db, firm);
}

/**
 * Fills prices on Meesho orders that have none (blank or 0) from the prices
 * already read off the inventory pages: same SKU, same size or a size-less
 * price. Run after every capture, so an order that arrives after its SKU's
 * price was read gets it straight away.
 */
export async function fillPrices(db: D1Database, firm: string): Promise<void> {
  await db
    .prepare(
      `UPDATE orders SET dirty = 1, updated_at = ?1, price = (
         SELECT p.price FROM prices p WHERE p.firm = orders.firm AND p.sku = orders.sku
           AND (p.size = COALESCE(orders.size, '') OR p.size = '') ORDER BY p.size = '' LIMIT 1)
       WHERE firm = ?2 AND platform = 'Meesho' AND (price IS NULL OR price = 0)
         AND EXISTS (SELECT 1 FROM prices p WHERE p.firm = orders.firm AND p.sku = orders.sku
           AND (p.size = COALESCE(orders.size, '') OR p.size = ''))`,
    )
    .bind(nowIso(), firm)
    .run();
}

export async function dirtyOrders(db: D1Database, firm: string): Promise<OrderRow[]> {
  const { results } = await db
    .prepare("SELECT * FROM orders WHERE firm = ? AND dirty = 1 ORDER BY updated_at")
    .bind(firm)
    .all<DbOrder>();
  return results.map(fromDb);
}

export async function markSynced(db: D1Database, firm: string, notes: Map<string, string | null>): Promise<void> {
  const at = nowIso();
  const stmts = [...notes].map(([id, n]) =>
    db
      .prepare("UPDATE orders SET dirty = 0, sheet_notes = ?, synced_at = ? WHERE firm = ? AND sub_order_id = ?")
      .bind(n, at, firm, id),
  );
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
}

/** A short lease so the cron job and a manual sync never write the same tab at once. */
export async function takeLock(db: D1Database, name: string, seconds: number): Promise<boolean> {
  const now = new Date();
  const until = new Date(now.getTime() + seconds * 1000).toISOString();
  const row = await db
    .prepare(
      `INSERT INTO locks (name, until) VALUES (?, ?)
       ON CONFLICT (name) DO UPDATE SET until = excluded.until WHERE locks.until < ?
       RETURNING name`,
    )
    .bind(name, until, now.toISOString())
    .first();
  return row !== null;
}

export async function releaseLock(db: D1Database, name: string): Promise<void> {
  await db.prepare("DELETE FROM locks WHERE name = ?").bind(name).run();
}
