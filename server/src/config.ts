import { UserError } from "./errors.js";

/**
 * Configuration kept in D1 and edited on the admin page. The extension reads
 * its part through /api/config, so nothing is set inside the extension
 * except the server address and its pairing.
 */

/**
 * How a page is read in a "recent orders" sync:
 * - all: read the whole list (scrolling to load every row)
 * - top: read only the first screen, enough to catch orders that just moved there
 * - skip: read only in a full sync
 * A full sync always reads every page in full.
 */
export type RecentMode = "all" | "top" | "skip";
export const RECENT_MODES: RecentMode[] = ["all", "top", "skip"];

export interface PanelPage {
  label: string;
  /** Path on supplier.meesho.com. {store} is replaced with the firm's Meesho store id. */
  path: string;
  recent: RecentMode;
}

export interface ExtensionSettings {
  /** Minutes between automatic syncs while Chrome is open. 0 turns automatic sync off. */
  autoSyncMinutes: number;
  /** How long the extension waits on each panel page for data to load. */
  pageWaitSeconds: number;
  /** Scroll each table to load every row (the panel loads rows as you scroll). */
  scrollPages: boolean;
  /** Open the pages in a background tab during a sync. */
  pages: PanelPage[];
  /** An automatic sync is a full sync when the last full one is older than this. 0 = automatic syncs are always recent. */
  fullSyncEveryHours: number;
  /** Automatic syncs are skipped from this hour (IST, 0-23) until quietToHour. null = no quiet hours. */
  quietFromHour: number | null;
  /** Automatic syncs resume at this hour (IST, 0-23). The window may run past midnight. */
  quietToHour: number | null;
  /** Seconds spent on a page read as "first screen only". */
  firstScreenSeconds: number;
  /** Most SKUs whose price is looked up in one sync. 0 turns price lookups off. */
  priceLookupsPerSync: number;
  /** Seconds spent on each price search. */
  priceWaitSeconds: number;
  /** Hours before a SKU that was searched is searched again. */
  priceRetryHours: number;
}

export interface Firm {
  name: string;
  sheetTab: string;
  storeId: string | null;
  /** Flipkart Seller Hub account name; null = Flipkart is not read for this firm. */
  flipkartAccount: string | null;
  /** Amazon Seller Central account name; null = Amazon is not read for this firm. */
  amazonAccount: string | null;
  active: boolean;
}

export const DEFAULT_EXTENSION: ExtensionSettings = {
  autoSyncMinutes: 30,
  pageWaitSeconds: 8,
  scrollPages: true,
  fullSyncEveryHours: 24,
  quietFromHour: null,
  quietToHour: null,
  firstScreenSeconds: 6,
  priceLookupsPerSync: 30,
  priceWaitSeconds: 5,
  priceRetryHours: 24,
  pages: [
    { label: "Pending", path: "/panel/v3/new/fulfillment/{store}/orders/pending", recent: "all" },
    { label: "Ready to Ship", path: "/panel/v3/new/fulfillment/{store}/orders/ready-to-ship", recent: "all" },
    { label: "Shipped", path: "/panel/v3/new/fulfillment/{store}/orders/shipped", recent: "top" },
    { label: "Cancelled", path: "/panel/v3/new/fulfillment/{store}/orders/cancelled", recent: "top" },
    { label: "Returns in transit", path: "/panel/v3/new/fulfillment/{store}/returns/returnTracking-intransit", recent: "skip" },
    { label: "Returns out for delivery", path: "/panel/v3/new/fulfillment/{store}/returns/returnTracking-ofd_reverse", recent: "skip" },
    { label: "Returns delivered", path: "/panel/v3/new/fulfillment/{store}/returns/returnTracking-completed_delivered", recent: "skip" },
    { label: "Returns lost", path: "/panel/v3/new/fulfillment/{store}/returns/returnTracking-completed_lost", recent: "skip" },
    { label: "Claims", path: "/panel/v3/new/fulfillment/{store}/claims", recent: "skip" },
    // Stock, payment and ads figures (src/meesho-facts.ts).
    { label: "Inventory", path: "/panel/v3/new/services/{store}/inventory", recent: "skip" },
    { label: "Out of stock", path: "/panel/v3/new/services/{store}/inventory?tab=active&subtab=out_of_stock", recent: "skip" },
    { label: "Payments", path: "/panel/v3/new/payouts/{store}/payments", recent: "skip" },
    { label: "Upcoming payments", path: "/panel/v3/new/payouts/{store}/payments/due-payment", recent: "skip" },
    { label: "Previous payments", path: "/panel/v3/new/payouts/{store}/payments/previous-payments", recent: "skip" },
    { label: "Ads", path: "/panel/v3/new/ads/{store}/advertisement", recent: "skip" },
  ],
};

/** A sensible recent-sync setting for a page saved before the setting existed. */
export function defaultRecentFor(path: string): RecentMode {
  const p = path.toLowerCase();
  if (/pending|ready-to-ship|readytoship/.test(p)) return "all";
  // Returns and claims are left for the full sync.
  if (/return|claim|delivered|lost|disposed/.test(p)) return "skip";
  return "top";
}

const now = () => new Date().toISOString();

async function getSetting<T>(db: D1Database, key: string): Promise<T | null> {
  const row = await db.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first<{ value: string }>();
  if (!row) return null;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return null;
  }
}

async function putSetting(db: D1Database, key: string, value: unknown): Promise<void> {
  await db
    .prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .bind(key, JSON.stringify(value), now())
    .run();
}

/** What the profit page takes off: ₹ per order placed for packing, and each site's fee as a % of sales. */
/**
 * The typed rates of the Profit and loss tab; the fee slabs are in fees.ts. Packing, the Meesho fee
 * and Amazon shipping are rupees per order with GST. meeshoLower is the % of sales lost because
 * some orders sell below the saved price. The defaults are averages of settled orders, December 2026.
 */
export interface ProfitRates { packing: number; meeshoFee: number; meeshoLower: number; amazonShipping: number }
export const DEFAULT_PROFIT_RATES: ProfitRates = { packing: 20, meeshoFee: 11, meeshoLower: 2.2, amazonShipping: 107 };
const RATE_NAMES: Record<keyof ProfitRates, string> = {
  packing: "Packing", meeshoFee: "Meesho fee", meeshoLower: "Meesho sold below the saved price", amazonShipping: "Amazon shipping",
};

export async function getProfitRates(db: D1Database): Promise<ProfitRates> {
  // Settings saved before the fee slabs also hold a flat % per site, no longer used.
  const saved = (await getSetting<Partial<ProfitRates>>(db, "profit_rates")) ?? {};
  const rates = { ...DEFAULT_PROFIT_RATES };
  for (const key of Object.keys(rates) as (keyof ProfitRates)[]) rates[key] = saved[key] ?? rates[key];
  return rates;
}

export async function saveProfitRates(db: D1Database, input: unknown): Promise<ProfitRates> {
  const sent = (input ?? {}) as Partial<Record<keyof ProfitRates, unknown>>;
  const rates = await getProfitRates(db);
  for (const key of Object.keys(DEFAULT_PROFIT_RATES) as (keyof ProfitRates)[]) {
    if (sent[key] === undefined) continue;
    const n = typeof sent[key] === "number" ? sent[key] : NaN;
    const max = key === "meeshoLower" ? 100 : 10_000;
    if (!Number.isFinite(n) || n < 0 || n > max) {
      throw new UserError(`${RATE_NAMES[key]} must be a number from 0 to ${max}.`);
    }
    rates[key] = n;
  }
  await putSetting(db, "profit_rates", rates);
  return rates;
}

/** On unless turned off on the SKUs tab: new seller SKUs with a sure match are linked by themselves. */
export async function getSkuAutolink(db: D1Database): Promise<boolean> {
  return (await getSetting<boolean>(db, "sku_autolink")) !== false;
}

export async function saveSkuAutolink(db: D1Database, on: boolean): Promise<{ autolink: boolean }> {
  await putSetting(db, "sku_autolink", on);
  return { autolink: on };
}

export async function getSheetId(db: D1Database): Promise<string | null> {
  return getSetting<string>(db, "sheet_id");
}

/** Off until the admin checks the first orders read from Meesho. */
export async function getSheetWrites(db: D1Database): Promise<boolean> {
  return (await getSetting<boolean>(db, "sheet_writes")) === true;
}

/**
 * Meesho's return tabs as they were first (wrongly) saved, and their real addresses. The old
 * addresses open a page that loads no returns, so a saved setting that still has one is corrected.
 */
const MEESHO_RETURN_TABS: Record<string, string> = {
  "in-transit": "intransit",
  "out-for-delivery": "ofd_reverse",
  delivered: "completed_delivered",
  lost: "completed_lost",
};

export function fixReturnTabPath(path: string): string {
  return path.replace(/(\/returns\/returnTracking-)([a-z-]+)(?=$|[?#])/, (all, head: string, tab: string) =>
    MEESHO_RETURN_TABS[tab] ? head + MEESHO_RETURN_TABS[tab] : all,
  );
}

export async function getExtensionSettings(db: D1Database): Promise<ExtensionSettings> {
  const saved = await getSetting<Partial<ExtensionSettings>>(db, "extension");
  const merged = { ...DEFAULT_EXTENSION, ...(saved ?? {}) };
  return {
    ...merged,
    pages: merged.pages.map((p) => ({
      ...p,
      path: fixReturnTabPath(p.path),
      recent: RECENT_MODES.includes(p.recent) ? p.recent : defaultRecentFor(p.path),
    })),
  };
}

/** Accepts a sheet link or a bare id. */
export function parseSheetId(input: string): string | null {
  const s = input.trim();
  const fromUrl = s.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,})/);
  if (fromUrl) return fromUrl[1]!;
  return /^[a-zA-Z0-9_-]{20,}$/.test(s) ? s : null;
}

/** A whole number in range; a setting that was not sent keeps its default. */
function wholeNumber(value: unknown, fallback: number, min: number, max: number, name: string): number {
  const n = value === undefined ? fallback : Number(value);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new UserError(`${name} must be a whole number from ${min} to ${max}.`);
  }
  return n;
}

/** Both hours, or neither. Empty or null = no quiet hours. Equal hours are refused, since they would mean nothing. */
export function validateQuietHours(from: unknown, to: unknown): { quietFromHour: number | null; quietToHour: number | null } {
  const blank = (x: unknown) => x === null || x === undefined || x === "";
  if (blank(from) && blank(to)) return { quietFromHour: null, quietToHour: null };
  if (blank(from) || blank(to)) throw new UserError("Quiet hours need both a start and an end hour, or neither.");
  const f = Number(from), t = Number(to);
  if (!Number.isInteger(f) || !Number.isInteger(t) || f < 0 || f > 23 || t < 0 || t > 23) {
    throw new UserError("Quiet hours must be whole hours from 0 to 23.");
  }
  if (f === t) throw new UserError("Quiet hours must start and end at different hours.");
  return { quietFromHour: f, quietToHour: t };
}

/** True when the time is inside the quiet window (IST). A window such as 21 to 9 runs past midnight. */
export function inQuietHours(nowMs: number, from: number | null | undefined, to: number | null | undefined): boolean {
  if (from == null || to == null || from === to) return false;
  const hour = new Date(nowMs + IST_OFFSET_MS).getUTCHours();
  return from < to ? hour >= from && hour < to : hour >= from || hour < to;
}

const IST_OFFSET_MS = 330 * 60_000;

export function validateExtensionSettings(input: unknown): ExtensionSettings {
  const v = (input ?? {}) as Partial<ExtensionSettings>;
  const minutes = Number(v.autoSyncMinutes);
  const wait = Number(v.pageWaitSeconds);
  const fullHours = v.fullSyncEveryHours === undefined ? DEFAULT_EXTENSION.fullSyncEveryHours : Number(v.fullSyncEveryHours);
  if (!Number.isInteger(fullHours) || fullHours < 0 || fullHours > 720) {
    throw new UserError("Full sync interval must be a whole number of hours from 0 to 720.");
  }
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > 1440) {
    throw new UserError("Auto-sync minutes must be a whole number from 0 to 1440.");
  }
  if (!Number.isFinite(wait) || wait < 3 || wait > 60) {
    throw new UserError("Page wait must be between 3 and 60 seconds.");
  }
  const d = DEFAULT_EXTENSION;
  const extra = {
    firstScreenSeconds: wholeNumber(v.firstScreenSeconds, d.firstScreenSeconds, 3, 60, "First screen wait"),
    priceLookupsPerSync: wholeNumber(v.priceLookupsPerSync, d.priceLookupsPerSync, 0, 100, "Price lookups per sync"),
    priceWaitSeconds: wholeNumber(v.priceWaitSeconds, d.priceWaitSeconds, 3, 60, "Price search wait"),
    priceRetryHours: wholeNumber(v.priceRetryHours, d.priceRetryHours, 1, 720, "Price retry hours"),
  };
  if (!Array.isArray(v.pages) || v.pages.length === 0 || v.pages.length > 30) {
    throw new UserError("Add between 1 and 30 panel pages.");
  }
  const pages = v.pages.map((p, i) => {
    const label = String(p?.label ?? "").trim();
    const path = String(p?.path ?? "").trim();
    if (!label) throw new UserError(`Page ${i + 1} needs a name.`);
    if (!path.startsWith("/") || /\s/.test(path)) {
      throw new UserError(`Page "${label}" needs a path starting with / (no spaces).`);
    }
    const recent = (p as Partial<PanelPage>)?.recent;
    if (recent !== undefined && !RECENT_MODES.includes(recent)) {
      throw new UserError(`Page "${label}": recent sync must be all, top or skip.`);
    }
    return { label: label.slice(0, 60), path: path.slice(0, 300), recent: recent ?? defaultRecentFor(path) };
  });
  if (!pages.some((p) => p.recent !== "skip")) {
    throw new UserError("At least one page must be read in a recent sync.");
  }
  if (minutes !== 0 && minutes < 10) throw new UserError("Auto-sync can run at most every 10 minutes.");
  const quiet = validateQuietHours(v.quietFromHour, v.quietToHour);
  return {
    autoSyncMinutes: minutes,
    pageWaitSeconds: wait,
    scrollPages: Boolean(v.scrollPages),
    fullSyncEveryHours: fullHours,
    ...quiet,
    ...extra,
    pages,
  };
}

export async function saveSettings(
  db: D1Database,
  input: { sheetId?: unknown; extension?: unknown; sheetWrites?: unknown },
): Promise<void> {
  if (input.sheetWrites !== undefined) {
    await putSetting(db, "sheet_writes", input.sheetWrites === true);
  }
  if (input.sheetId !== undefined) {
    const id = parseSheetId(String(input.sheetId));
    if (!id) throw new UserError("That doesn't look like a Google Sheet link or id.");
    await putSetting(db, "sheet_id", id);
  }
  if (input.extension !== undefined) {
    await putSetting(db, "extension", validateExtensionSettings(input.extension));
  }
}

interface DbFirm {
  name: string;
  sheet_tab: string;
  store_id: string | null;
  flipkart_account: string | null;
  amazon_account: string | null;
  active: number;
}

export async function listFirms(db: D1Database, activeOnly = false): Promise<Firm[]> {
  const { results } = await db
    .prepare(`SELECT name, sheet_tab, store_id, flipkart_account, amazon_account, active FROM firms ${activeOnly ? "WHERE active = 1" : ""} ORDER BY name`)
    .all<DbFirm>();
  return results.map((r) => ({ name: r.name, sheetTab: r.sheet_tab, storeId: r.store_id, flipkartAccount: r.flipkart_account, amazonAccount: r.amazon_account, active: r.active === 1 }));
}

export async function getFirm(db: D1Database, name: string): Promise<Firm | null> {
  const r = await db
    .prepare("SELECT name, sheet_tab, store_id, flipkart_account, amazon_account, active FROM firms WHERE name = ?")
    .bind(name)
    .first<DbFirm>();
  return r ? { name: r.name, sheetTab: r.sheet_tab, storeId: r.store_id, flipkartAccount: r.flipkart_account, amazonAccount: r.amazon_account, active: r.active === 1 } : null;
}

export async function saveFirm(
  db: D1Database,
  input: { name?: unknown; sheetTab?: unknown; storeId?: unknown; flipkartAccount?: unknown; amazonAccount?: unknown; active?: unknown },
): Promise<Firm> {
  const name = String(input.name ?? "").trim();
  const sheetTab = String(input.sheetTab ?? "").trim();
  const storeId = String(input.storeId ?? "").trim() || null;
  if (!name || name.length > 80) throw new UserError("Firm name is required (up to 80 characters).");
  if (!sheetTab || sheetTab.length > 100) throw new UserError("Sheet tab name is required.");
  if (storeId && !/^[A-Za-z0-9_-]{2,64}$/.test(storeId)) throw new UserError("Store id can use letters, digits, - and _.");
  // Not sent (an older admin page) keeps what is saved.
  const saved = await getFirm(db, name);
  const account = (value: unknown, kept: string | null | undefined, platform: string) => {
    const v = value === undefined ? (kept ?? null) : String(value ?? "").trim() || null;
    if (v && !/^[A-Za-z0-9._@&()' -]{4,80}$/.test(v)) throw new UserError(`${platform} account name: 4 to 80 letters, digits and spaces.`);
    return v;
  };
  const flipkartAccount = account(input.flipkartAccount, saved?.flipkartAccount, "Flipkart");
  const amazonAccount = account(input.amazonAccount, saved?.amazonAccount, "Amazon");
  const active = input.active === undefined ? true : Boolean(input.active);
  await db
    .prepare(
      `INSERT INTO firms (name, sheet_tab, store_id, flipkart_account, amazon_account, active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (name) DO UPDATE SET sheet_tab = excluded.sheet_tab, store_id = excluded.store_id,
         flipkart_account = excluded.flipkart_account, amazon_account = excluded.amazon_account,
         active = excluded.active`,
    )
    .bind(name, sheetTab, storeId, flipkartAccount, amazonAccount, active ? 1 : 0, now())
    .run();
  return { name, sheetTab, storeId, flipkartAccount, amazonAccount, active };
}

/** The extension reports the store id it sees in the panel address; kept only if none is set. */
export async function rememberStoreId(db: D1Database, firm: string, storeId: string): Promise<void> {
  if (!/^[A-Za-z0-9_-]{2,64}$/.test(storeId)) return;
  await db.prepare("UPDATE firms SET store_id = ? WHERE name = ? AND store_id IS NULL").bind(storeId, firm).run();
}
