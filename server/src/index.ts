import { adsReport, saveCampaignDays } from "./ads.js";
import { IMAGE_HOSTS, photoResponse } from "./images.js";
import ADMIN_HTML from "./admin.html";
import BOARD_HTML from "./board.html";
import DAILY_HTML from "./daily.html";
import ZXING_JS from "./vendor/zxing.txt";
import {
  getExtensionSettings,
  getFirm,
  getSheetId,
  getSheetWrites,
  listFirms,
  rememberStoreId,
  saveFirm,
  saveProfitRates,
  saveSettings,
  saveSkuAutolink,
} from "./config.js";
import {
  applyPatches,
  applyPrices,
  createDevice,
  findDevice,
  pairDevice,
  renewPairCode,
  sha256Hex,
  storeCapture,
  type Device,
} from "./db.js";
import { findProblems } from "./alerts.js";
import { listedOrders, markUnlistedShipped, saveListed } from "./listed.js";
import { marketSection, readFacts, saveFacts, type Section } from "./market-facts.js";
import { paymentLists, readOrderPayments, saveOrderPayments } from "./order-payments.js";
import { readListings, saveListings, setListing, topSkus } from "./listings.js";
import type { ClaimRow } from "./today.js";
import { UserError } from "./errors.js";
import { missingPrices, requestedSkus, requestLookups, saveOrderPrice } from "./missing-prices.js";
import { formatSheetDate } from "./dates.js";
import { extract, parseJsonSafe } from "./extract.js";
import { parseServiceAccount } from "./google.js";
import { COMMANDS, cleanReport, listBrowsers, queueCommand, recordCheckIn, type CommandType } from "./remote.js";
import { prepareSheet, syncAll, syncFirm, testSheet } from "./sync.js";
import { platformOfUrl } from "./sites.js";
import { completeLists, markLeftReady, mayBeReadyList, readyPart, type ReadyPart } from "./ready-list.js";
import { ordersSummary, overviewSummary, returnsSummary } from "./today.js";
import { deleteExpense, saveExpense } from "./expenses.js";
import { profitReport } from "./profit.js";
import { ordersReport } from "./reports.js";
import { addStages, findLabel, foundStock, markOrder, moveOrder, packingSummary, pulledFromPile, scanLabel, setStock, undoStep } from "./marks.js";
import { boardSummary, orderHistory } from "./board.js";
import {
  addStaff, cleanStaff, deleteStaff, listStaff, newStaffPin, PinError, signOutStaff, staffFromToken, staffLogin, staffLogout, staffMay, STAFF_TOKEN_PREFIX,
  updateStaff, type Caller,
} from "./staff.js";
import { cameBackDay, dailyOrders } from "./daily.js";
import { returnsList } from "./returns-list.js";
import { QUICK_NOTES, receiveOne, receiveTally, saveReturnNote, scanReturn, undoReceive } from "./return-checks.js";
import { amazonNeedingTracking, saveLabelFlags, savePackets } from "./labels.js";
import {
  autoLinkSkus, deleteMaster, deleteProduct, importMaster, importSheet, keepLinks, mapSkus, MASTER_OF_ORDER, saveMaster, saveProduct, setPrice, skuOverview,
} from "./sku-master.js";
import type { Env } from "./types.js";
import { EXTENSION_VERSION, SERVER_VERSION } from "./version.js";

const MAX_CAPTURES = 40;
const MAX_BODY_CHARS = 1_500_000;
const KEEP_CAPTURES_DAYS = 21;
/** Flipkart and Amazon responses are large and read on arrival, so they are kept briefly. */
const KEEP_OTHER_CAPTURES_DAYS = 3;
/** Sheet syncs add a few hundred history rows a day; each firm's latest is kept however old. */
const KEEP_SYNC_RUNS_DAYS = 3;
/** One index lookup per firm, however long the history is. */
const LATEST_RUN_IDS = "SELECT (SELECT MAX(r.id) FROM sync_runs r WHERE r.firm = f.name) FROM firms f";
/** The scheduled run in this UTC hour also removes old captures and sync history. */
const CLEANUP_HOUR_UTC = 21;

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

const fail = (status: number, message: string) => json({ error: message }, status);

function bearer(req: Request): string | null {
  const m = (req.headers.get("authorization") ?? "").match(/^Bearer\s+(.+)$/i);
  return m ? m[1]!.trim() : null;
}

async function sameSecret(a: string, b: string): Promise<boolean> {
  const [ha, hb] = await Promise.all([sha256Hex(a), sha256Hex(b)]);
  let diff = 0;
  for (let i = 0; i < ha.length; i++) diff |= ha.charCodeAt(i) ^ hb.charCodeAt(i);
  return diff === 0;
}

async function body<T>(req: Request): Promise<T> {
  try {
    return (await req.json()) as T;
  } catch {
    throw new UserError("Request body must be JSON.");
  }
}

/* ---------------- extension API ---------------- */

/** Prices are looked up only for orders placed in this many days, today included. */
const PRICE_LOOKUP_DAYS = 7;

/**
 * SKUs of this firm's recent orders (any status but Cancelled) that have no
 * price and whose SKU has no saved price yet, Pending first, leaving out ones
 * searched recently. Orders already written to the sheet are included: the
 * price is saved in the app (the sheet keeps what it has, as before).
 */
async function skusNeedingPrice(env: Env, firm: string): Promise<string[]> {
  const { priceLookupsPerSync, priceRetryHours } = await getExtensionSettings(env.DB);
  if (priceLookupsPerSync === 0) return [];
  const since = new Date(Date.now() - priceRetryHours * 3_600_000).toISOString();
  const days = Array.from({ length: PRICE_LOOKUP_DAYS }, (_, i) => formatSheetDate(Date.now() - i * 86_400_000));
  const { results } = await env.DB.prepare(
    `SELECT o.sku, MIN(o.status_rank) AS r, MAX(o.updated_at) AS u FROM orders o
     WHERE o.firm = ?1 AND o.platform = 'Meesho' AND (o.price IS NULL OR o.price = 0) AND o.sku IS NOT NULL AND o.sku <> ''
       AND o.status <> 'Cancelled' AND o.order_date IN (SELECT value FROM json_each(?4))
       AND NOT EXISTS (SELECT 1 FROM prices p WHERE p.firm = ?1 AND p.sku = o.sku)
       AND NOT EXISTS (SELECT 1 FROM price_lookups l WHERE l.firm = ?1 AND l.sku = o.sku AND l.tried_at > ?2)
     GROUP BY o.sku ORDER BY r ASC, u DESC LIMIT ?3`,
  )
    .bind(firm, since, priceLookupsPerSync, JSON.stringify(days))
    .all<{ sku: string }>();
  // SKUs asked for from admin's Missing prices go first, whatever their date or status.
  const asked = await requestedSkus(env.DB, firm, priceLookupsPerSync);
  return [...new Set([...asked, ...results.map((r) => r.sku)])].slice(0, priceLookupsPerSync);
}

/** Everything an extension is told. configVersion changes whenever any of it does. */
async function extensionConfig(env: Env, device: Pick<Device, "firm" | "label">) {
  const firm = await getFirm(env.DB, device.firm);
  const settings = await getExtensionSettings(env.DB);
  const config = {
    firm: device.firm,
    device: device.label,
    sheetTab: firm?.sheetTab ?? null,
    storeId: firm?.storeId ?? null,
    flipkartAccount: firm?.flipkartAccount ?? null,
    amazonAccount: firm?.amazonAccount ?? null,
    active: firm?.active ?? false,
    ...settings,
    serverVersion: SERVER_VERSION,
    latestExtensionVersion: EXTENSION_VERSION,
    /** Opened during a sync to read Meesho prices; {store} and {sku} are filled in. */
    priceSearchPath: "/panel/v3/new/services/{store}/inventory/search?query={sku}&type=product",
  };
  // The browser's name is left out of the version: it can't change after pairing.
  const configVersion = (await sha256Hex(JSON.stringify({ ...config, device: undefined }))).slice(0, 16);
  return { ...config, configVersion };
}

/** Every browser, the totals and whatever needs attention. Independent queries run together. */
async function browsersOverview(env: Env) {
  const [firms, settings, seen, sheetRuns, claims] = await Promise.all([
    listFirms(env.DB),
    getExtensionSettings(env.DB),
    env.DB.prepare("SELECT firm, platform, at FROM data_seen").all<{ firm: string; platform: string; at: string }>(),
    env.DB.prepare(
      `SELECT firm, started_at, error FROM sync_runs WHERE id IN (${LATEST_RUN_IDS})`,
    ).all<{ firm: string; started_at: string; error: string | null }>(),
    env.DB.prepare(
      "SELECT firm, ticket, status, can_reopen, reopen_till FROM order_claims WHERE status = 'Rejected' AND can_reopen = 1",
    ).all<Pick<ClaimRow, "firm" | "ticket" | "status" | "can_reopen" | "reopen_till">>(),
  ]);
  const versions = new Map(
    await Promise.all(
      firms.map(async (f) => [f.name, (await extensionConfig(env, { firm: f.name, label: "" })).configVersion] as const),
    ),
  );
  const browsers = await listBrowsers(env.DB, versions);
  const problems = findProblems({
    now: Date.now(),
    autoSyncMinutes: settings.autoSyncMinutes,
    quietFromHour: settings.quietFromHour,
    quietToHour: settings.quietToHour,
    latestExtensionVersion: EXTENSION_VERSION,
    browsers: browsers.devices,
    firms,
    seen: seen.results,
    sheetRuns: sheetRuns.results,
    claims: claims.results,
  });
  return { ...browsers, problems };
}

interface CaptureIn {
  pageUrl?: unknown;
  apiUrl?: unknown;
  text?: unknown;
}

async function handleCapture(req: Request, env: Env, device: Device): Promise<Response> {
  const data = await body<{ captures?: CaptureIn[] }>(req);
  const captures = Array.isArray(data.captures) ? data.captures : null;
  if (!captures) return fail(400, "Send { captures: [{ pageUrl, apiUrl, text }] }.");
  if (captures.length > MAX_CAPTURES) return fail(413, `Send at most ${MAX_CAPTURES} captures per request.`);

  let stored = 0;
  let duplicates = 0;
  let ordersChanged = 0;
  let ordersSeen = 0;
  const firm = await getFirm(env.DB, device.firm);
  // Which sites this firm's browsers may send data from.
  const sources = [
    "https://supplier.meesho.com/",
    ...(firm?.flipkartAccount ? ["https://seller.flipkart.com/"] : []),
    ...(firm?.amazonAccount ? ["https://sellercentral.amazon.in/", "https://advertising.amazon.in/"] : []),
  ];
  const received = new Set<string>(); // sites this request brought data from
  const ready: ReadyPart[] = [];
  const listed = new Set<string>();
  let wholeList = false;
  for (const c of captures) {
    if (typeof c.text !== "string" || typeof c.pageUrl !== "string") continue;
    if (!sources.some((s) => (c.pageUrl as string).startsWith(s)) || c.text.length > MAX_BODY_CHARS) continue;
    received.add(platformOfUrl(c.pageUrl)!);
    const apiUrl = typeof c.apiUrl === "string" ? c.apiUrl : "";
    // Looked at even when already stored: an unchanged part still belongs to the list.
    let readyListPart = false;
    if (mayBeReadyList(c.pageUrl, apiUrl)) {
      const part = readyPart(parseJsonSafe(c.text), c.pageUrl, apiUrl);
      if (part) ready.push(part);
      readyListPart = part !== null;
    }
    const orderList = c.pageUrl.startsWith("https://seller.flipkart.com/") ? listedOrders(parseJsonSafe(c.text), c.pageUrl) : null;
    orderList?.open.forEach((id) => listed.add(id));
    wholeList ||= orderList?.wholeList ?? false;
    // Saved even when the response is already stored: unchanged figures are still current.
    const facts = readFacts(apiUrl, c.pageUrl, parseJsonSafe(c.text));
    await saveFacts(env.DB, device.firm, facts, new Date().toISOString());
    await saveCampaignDays(env.DB, device.firm, facts, new Date().toISOString());
    await saveOrderPayments(env.DB, device.firm, readOrderPayments(apiUrl, c.pageUrl, parseJsonSafe(c.text)), new Date().toISOString());
    // The catalog ID / FSN / ASIN of each seller SKU in it, for the SKU master.
    await saveListings(env.DB, device.firm, readListings(c.pageUrl, parseJsonSafe(c.text)), new Date().toISOString());
    const id = await storeCapture(env.DB, {
      firm: device.firm,
      deviceId: device.id,
      pageUrl: c.pageUrl.slice(0, 500),
      apiUrl: typeof c.apiUrl === "string" ? c.apiUrl.slice(0, 500) : "",
      body: c.text,
      hash: await sha256Hex(c.text),
    });
    if (id === null) {
      duplicates++;
      // An unchanged ready-list part is still applied: an order on it that was taken for
      // picked up (marked Shipped) in between goes back to Ready to Ship.
      const parsed = readyListPart ? parseJsonSafe(c.text) : null;
      if (parsed !== null) ordersChanged += await applyPatches(env.DB, device.firm, extract(parsed, c.pageUrl).patches);
      continue;
    }
    stored++;
    const parsed = parseJsonSafe(c.text);
    if (parsed === null) continue;
    const { patches, prices } = extract(parsed, c.pageUrl);
    ordersSeen += patches.length;
    ordersChanged += await applyPatches(env.DB, device.firm, patches);
    await saveLabelFlags(env.DB, device.firm, patches, new Date().toISOString());
    await savePackets(env.DB, device.firm, patches, new Date().toISOString());
    await applyPrices(env.DB, device.firm, prices);
    await env.DB.prepare("UPDATE captures SET orders_found = ? WHERE id = ?").bind(patches.length, id).run();
  }
  await saveListed(env.DB, device.firm, listed, wholeList, new Date().toISOString());
  // Picked-up Flipkart orders leave every list for hours before In Transit shows them.
  if (wholeList) ordersChanged += await markUnlistedShipped(env.DB, device.firm, new Date().toISOString());
  // After every patch, so orders on the list are already marked as on it.
  for (const [platform, ids] of completeLists(ready)) {
    ordersChanged += await markLeftReady(env.DB, device.firm, platform, ids);
  }
  if (received.size) {
    const at = new Date().toISOString();
    await env.DB.batch(
      [...received].map((platform) =>
        env.DB.prepare(
          `INSERT INTO data_seen (firm, platform, at) VALUES (?, ?, ?)
           ON CONFLICT (firm, platform) DO UPDATE SET at = excluded.at`,
        ).bind(device.firm, platform, at),
      ),
    );
  }
  return json({ firm: device.firm, stored, duplicates, ordersSeen, ordersChanged });
}

async function firmStatus(env: Env, firm: string) {
  const [counts, waiting, lastRun, lastCapture] = await Promise.all([
    env.DB.prepare(
      "SELECT COALESCE(status, 'Unknown') AS status, COUNT(*) AS n FROM orders WHERE firm = ? GROUP BY status",
    )
      .bind(firm)
      .all<{ status: string; n: number }>(),
    env.DB.prepare("SELECT COUNT(*) AS n FROM orders WHERE firm = ? AND dirty = 1")
      .bind(firm)
      .first<{ n: number }>(),
    env.DB.prepare(
      "SELECT trigger, started_at, finished_at, cells_updated, rows_appended, error FROM sync_runs WHERE firm = ? ORDER BY id DESC LIMIT 1",
    )
      .bind(firm)
      .first(),
    env.DB.prepare("SELECT MAX(created_at) AS at FROM captures WHERE firm = ?")
      .bind(firm)
      .first<{ at: string | null }>(),
  ]);
  return {
    firm,
    statusCounts: Object.fromEntries(counts.results.map((r) => [r.status, r.n])),
    waitingForSheet: waiting?.n ?? 0,
    lastSheetSync: lastRun ?? null,
    lastCaptureAt: lastCapture?.at ?? null,
  };
}

async function handleExtensionApi(req: Request, env: Env, url: URL): Promise<Response> {
  if (url.pathname === "/api/pair" && req.method === "POST") {
    const { code } = await body<{ code?: string }>(req);
    const paired = code ? await pairDevice(env.DB, code) : null;
    if (!paired) return fail(400, "That pairing code is wrong, used or expired. Make a new one on the admin page.");
    return json({ key: paired.key, firm: paired.device.firm, device: paired.device.label });
  }

  const key = bearer(req);
  const device = key ? await findDevice(env.DB, key) : null;
  if (!device) return fail(401, "This browser is not paired, or its pairing was removed. Pair it again.");

  if (url.pathname === "/api/config" && req.method === "GET") return json(await extensionConfig(env, device));
  if (url.pathname === "/api/check-in" && req.method === "POST") {
    const data = await body<{ report?: unknown; ack?: unknown }>(req);
    const report = cleanReport(data.report);
    const command = await recordCheckIn(env.DB, device.id, report, typeof data.ack === "string" ? data.ack : null);
    const config = await extensionConfig(env, device);
    // Settings are sent only when the browser's copy is out of date.
    return json({ command, config: config.configVersion === report.configVersion ? null : config });
  }
  if (url.pathname === "/api/store" && req.method === "POST") {
    const { storeId } = await body<{ storeId?: string }>(req);
    if (storeId) await rememberStoreId(env.DB, device.firm, storeId);
    return json({ ok: true });
  }
  if (url.pathname === "/api/price-lookups" && req.method === "GET") {
    // Asked after the order pages are read, so this sync's new orders are included.
    return json({ skus: await skusNeedingPrice(env, device.firm) });
  }
  if (url.pathname === "/api/price-lookups" && req.method === "POST") {
    const { skus } = await body<{ skus?: unknown }>(req);
    const list = Array.isArray(skus) ? skus.filter((s): s is string => typeof s === "string").slice(0, 100) : [];
    const at = new Date().toISOString();
    if (list.length) {
      await env.DB.batch(
        list.map((sku) =>
          env.DB.prepare(
            `INSERT INTO price_lookups (firm, sku, tried_at) VALUES (?, ?, ?)
             ON CONFLICT (firm, sku) DO UPDATE SET tried_at = excluded.tried_at`,
          ).bind(device.firm, sku.slice(0, 120), at),
        ),
      );
    }
    return json({ recorded: list.length });
  }
  if (url.pathname === "/api/capture" && req.method === "POST") return handleCapture(req, env, device);
  if (url.pathname === "/api/sync" && req.method === "POST") return json(await syncFirm(env, device.firm, "extension"));
  if (url.pathname === "/api/status" && req.method === "GET") return json(await firmStatus(env, device.firm));
  if (url.pathname === "/api/meesho/payment-lists" && req.method === "GET") {
    return json({ lists: await paymentLists(env.DB, device.firm) });
  }
  if (url.pathname === "/api/amazon/needs-tracking" && req.method === "GET") {
    return json({ ids: await amazonNeedingTracking(env.DB, device.firm) });
  }
  return fail(404, "Not found.");
}

/* ---------------- admin API ---------------- */

function serviceAccountEmail(env: Env): string | null {
  try {
    return parseServiceAccount(env.GOOGLE_SERVICE_ACCOUNT_JSON ?? "").client_email;
  } catch {
    return null;
  }
}

async function handleAdminApi(req: Request, env: Env, url: URL): Promise<Response> {
  const p = url.pathname.replace(/^\/admin\/api/, "");
  const m = req.method;
  // A staff member signs a phone in with their PIN; the only call that needs no password.
  if (p === "/staff/login" && m === "POST") {
    try {
      const ctx = { ip: req.headers.get("cf-connecting-ip"), userAgent: req.headers.get("user-agent") };
      return json(await staffLogin(env.DB, await body(req), ctx));
    } catch (err) {
      if (err instanceof PinError) return json({ error: err.message, lockedUntil: err.lockedUntil }, err.status);
      throw err;
    }
  }
  const token = bearer(req);
  if (!env.ADMIN_TOKEN) return fail(500, "ADMIN_TOKEN is not set on the server. Run: npx wrangler secret put ADMIN_TOKEN");
  let caller: Caller;
  if (token?.startsWith(STAFF_TOKEN_PREFIX)) {
    // Staff reach only the order board and scan station, and only what their switches allow.
    const staff = await staffFromToken(env.DB, token);
    if (!staff) return fail(401, "You were signed out. Enter your PIN again.");
    if (p === "/staff/me" && m === "GET") return json({ role: "staff", ...staff });
    if (p === "/staff/logout" && m === "POST") return json(await staffLogout(env.DB, token));
    if (!staffMay(staff, m, p)) return fail(403, "Staff can't do this. Ask the owner.");
    caller = { role: "staff", ...staff };
  } else {
    if (!token || !(await sameSecret(token, env.ADMIN_TOKEN))) return fail(401, "Wrong admin password.");
    caller = { role: "admin", name: "Admin" };
  }
  /** The request body with who is pressing, for the order history. */
  const step = async () => ({ ...(await body<Record<string, unknown>>(req)), who: caller.name });

  if (p === "/staff/me" && m === "GET") return json({ role: "admin", name: "Admin", canStock: true, canMove: true });
  if (p === "/staff/logout" && m === "POST") return json({ ok: true });
  if (p === "/staff" && m === "GET") return json(await listStaff(env.DB));
  if (p === "/staff" && m === "POST") return json(await addStaff(env.DB, await body(req)));
  if (p === "/staff" && m === "PUT") return json(await updateStaff(env.DB, await body(req)));
  if (p === "/staff" && m === "DELETE") return json(await deleteStaff(env.DB, await body(req)));
  if (p === "/staff/pin" && m === "POST") return json(await newStaffPin(env.DB, await body(req)));
  if (p === "/staff/signout" && m === "POST") return json(await signOutStaff(env.DB, await body(req)));

  if (p === "/overview" && m === "GET") {
    const firms = await listFirms(env.DB);
    const [browsers, runs, status, sheetId, sheetWrites, extension] = await Promise.all([
      browsersOverview(env),
      env.DB.prepare(
        "SELECT id, firm, trigger, started_at, finished_at, cells_updated, rows_appended, error FROM sync_runs ORDER BY id DESC LIMIT 20",
      ).all(),
      Promise.all(firms.map((f) => firmStatus(env, f.name))),
      getSheetId(env.DB),
      getSheetWrites(env.DB),
      getExtensionSettings(env.DB),
    ]);
    return json({
      sheetId,
      sheetWrites,
      serviceAccountEmail: serviceAccountEmail(env),
      extension,
      firms,
      ...browsers,
      serverVersion: SERVER_VERSION,
      latestExtensionVersion: EXTENSION_VERSION,
      runs: runs.results,
      status,
    });
  }
  // One endpoint per admin tab, so a tab reads only what it shows.
  if (p === "/today" && m === "GET") return json(await overviewSummary(env.DB));
  if (p === "/today/orders" && m === "GET") return json(await ordersSummary(env.DB));
  if (p === "/today/returns" && m === "GET") return json(await returnsSummary(env.DB));
  if (p === "/returns/list" && m === "GET") return json(await returnsList(env.DB));
  // Returns in: staff scan returned parcels, mark them received and note their condition.
  if (p === "/returns/tally" && m === "GET") return json({ ...(await receiveTally(env.DB, Date.now(), caller.role === "staff" ? caller.name : null)), quickNotes: QUICK_NOTES });
  if (p === "/returns/scan" && m === "POST") return json(await scanReturn(env.DB, await step()));
  if (p === "/returns/receive" && m === "POST") return json(await receiveOne(env.DB, await step()));
  if (p === "/returns/undo" && m === "POST") return json(await undoReceive(env.DB, await step()));
  if (p === "/returns/note" && m === "PUT") return json(await saveReturnNote(env.DB, await step()));
  if (p === "/returns/came-back" && m === "GET") return json(await cameBackDay(env.DB, url.searchParams.get("day")));
  if (p === "/packing" && m === "GET") return json(await packingSummary(env.DB));
  // Looks a label up without marking anything.
  if (p === "/packing/find" && m === "POST") {
    const found = await findLabel(env.DB, await body(req));
    return json({ ...found, orders: addStages(found.orders) });
  }
  if (p === "/packing/scan" && m === "POST") return json(await scanLabel(env.DB, await step()));
  if (p === "/orders/mark" && m === "PUT") return json(await markOrder(env.DB, await step()));
  // The order board: stages, In stock / No stock, Found stock, one step back, a cancelled parcel out of the pile, and history.
  if (p === "/board" && m === "GET") return json(await boardSummary(env.DB, Date.now(), caller.role === "staff" ? caller.name : null));
  if (p === "/orders/stock" && m === "PUT") return json(await setStock(env.DB, await step()));
  if (p === "/orders/found" && m === "POST") return json(await foundStock(env.DB, await step()));
  if (p === "/orders/move" && m === "POST") return json(await moveOrder(env.DB, await step()));
  if (p === "/orders/undo" && m === "POST") return json(await undoStep(env.DB, await step()));
  if (p === "/orders/pulled" && m === "POST") return json(await pulledFromPile(env.DB, await step()));
  if (p === "/orders/history" && m === "GET") return json(await orderHistory(env.DB, url.searchParams.get("firm"), url.searchParams.get("id")));
  if (p === "/profit" && m === "GET") return json(await profitReport(env.DB, url.searchParams));
  if (p === "/profit/rates" && m === "PUT") return json(await saveProfitRates(env.DB, await body(req)));
  if (p === "/profit/expenses" && m === "PUT") return json(await saveExpense(env.DB, await body(req)));
  if (p === "/profit/expenses" && m === "DELETE") return json(await deleteExpense(env.DB, await body(req)));
  if (p === "/reports" && m === "GET") return json(await ordersReport(env.DB, url.searchParams));
  if (p === "/daily" && m === "GET") {
    return json(await dailyOrders(env.DB, { from: url.searchParams.get("from"), to: url.searchParams.get("to") }));
  }
  if (p === "/photo" && m === "GET") return photoResponse(url.searchParams.get("u"));
  if (p === "/ads" && m === "GET") return json(await adsReport(env.DB));
  const section = p.match(/^\/market\/(stock|payments)$/);
  if (section && m === "GET") {
    return json(await marketSection(env.DB, section[1] as Section, { includePaused: url.searchParams.get("paused") === "1" }));
  }
  if (p === "/skus" && m === "GET") return json(await skuOverview(env.DB));
  if (p === "/skus/import" && m === "POST") return json(await importMaster(env.DB, await body(req)));
  if (p === "/skus/sheet" && m === "POST") return json(await importSheet(env.DB, await body(req)));
  if (p === "/skus/map" && m === "PUT") {
    const input = await body<Parameters<typeof mapSkus>[1]>(req);
    const saved = await mapSkus(env.DB, input);
    // A link made by hand can make the match of others sure.
    return json({ ...saved, auto: input.code ? (await autoLinkSkus(env.DB)).linked : 0 });
  }
  if (p === "/skus/keep" && m === "POST") return json(await keepLinks(env.DB, await body(req)));
  if (p === "/skus/autolink" && m === "PUT") {
    const saved = await saveSkuAutolink(env.DB, (await body<{ on?: unknown }>(req)).on === true);
    return json({ ...saved, auto: (await autoLinkSkus(env.DB)).linked });
  }
  if (p === "/skus/master" && m === "POST") return json(await saveMaster(env.DB, await body(req)));
  if (p === "/skus/master" && m === "DELETE") return json(await deleteMaster(env.DB, await body(req)));
  if (p === "/skus/product" && m === "POST") return json(await saveProduct(env.DB, await body(req)));
  if (p === "/skus/product" && m === "DELETE") return json(await deleteProduct(env.DB, await body(req)));
  if (p === "/orders/missing-prices" && m === "GET") {
    return json({ orders: await missingPrices(env.DB, url.searchParams.get("cancelled") === "1") });
  }
  if (p === "/orders/price-lookups" && m === "POST") return json(await requestLookups(env.DB, await body(req)));
  if (p === "/orders/price" && m === "PUT") return json(await saveOrderPrice(env.DB, await body(req)));
  if (p === "/skus/price" && m === "PUT") return json(await setPrice(env.DB, await body(req)));
  if (p === "/skus/listing" && m === "PUT") return json(await setListing(env.DB, await body(req)));
  if (p === "/skus/top" && m === "GET") return json(await topSkus(env.DB, Object.fromEntries(url.searchParams)));
  if (p === "/browsers" && m === "GET") return json(await browsersOverview(env));
  if (p === "/commands" && m === "POST") {
    const { type, deviceId } = await body<{ type?: string; deviceId?: string }>(req);
    if (!COMMANDS.includes(type as CommandType)) throw new UserError("Command must be recent, full or stop.");
    const queued = await queueCommand(env.DB, type as CommandType, deviceId ?? null);
    if (!queued) throw new UserError("No paired browser to send that to.");
    return json({ queued });
  }
  if (p === "/settings" && m === "PUT") {
    const input = await body<Parameters<typeof saveSettings>[1]>(req);
    await saveSettings(env.DB, input);
    if (input.sheetId === undefined) return json({ ok: true });
    // A new sheet gets its tabs and dashboard right away. The link stays saved if that fails.
    try {
      return json({ ok: true, added: await prepareSheet(env) });
    } catch (err) {
      return json({ ok: true, setupError: err instanceof Error ? err.message : String(err) });
    }
  }
  if (p === "/firms" && m === "POST") return json(await saveFirm(env.DB, await body(req)));
  const firmDel = p.match(/^\/firms\/(.+)$/);
  if (firmDel && m === "DELETE") {
    const name = decodeURIComponent(firmDel[1]!);
    const used = await env.DB.prepare("SELECT COUNT(*) AS n FROM devices WHERE firm = ? AND revoked_at IS NULL")
      .bind(name)
      .first<{ n: number }>();
    if (used?.n) return fail(400, "Remove this firm's devices first, or pause the firm instead.");
    await env.DB.prepare("DELETE FROM firms WHERE name = ?").bind(name).run();
    return json({ ok: true });
  }
  if (p === "/devices" && m === "POST") {
    const { firm, label } = await body<{ firm?: string; label?: string }>(req);
    if (!firm || !(await getFirm(env.DB, firm))) throw new UserError("Pick a firm that exists.");
    return json(await createDevice(env.DB, firm, String(label ?? "").trim().slice(0, 80)));
  }
  const dev = p.match(/^\/devices\/([\w-]+)\/(revoke|repair)$/);
  if (dev && m === "POST") {
    if (dev[2] === "revoke") {
      await env.DB.prepare("UPDATE devices SET revoked_at = ?, key_hash = NULL, pair_code_hash = NULL WHERE id = ?")
        .bind(new Date().toISOString(), dev[1])
        .run();
      return json({ ok: true });
    }
    const renewed = await renewPairCode(env.DB, dev[1]!);
    return renewed ? json(renewed) : fail(404, "No such device.");
  }
  if (p === "/test-sheet" && m === "POST") return json({ results: await testSheet(env) });
  if (p === "/sync" && m === "POST") return json({ results: await syncAll(env, "admin") });
  if (p === "/resync" && m === "POST") {
    // Marks every order as changed so the next sync rewrites them all.
    const { firm } = await body<{ firm?: string }>(req);
    await env.DB.prepare("UPDATE orders SET dirty = 1 WHERE (?1 IS NULL OR firm = ?1)").bind(firm ?? null).run();
    return json({ results: await syncAll(env, "admin") });
  }
  if (p === "/captures" && m === "GET") {
    const firm = url.searchParams.get("firm");
    const { results } = await env.DB.prepare(
      `SELECT id, firm, page_url, api_url, orders_found, length(body) AS bytes, created_at FROM captures
       WHERE (?1 IS NULL OR firm = ?1) ORDER BY id DESC LIMIT 100`,
    )
      .bind(firm)
      .all();
    return json({ captures: results });
  }
  const cap = p.match(/^\/captures\/(\d+)$/);
  if (cap && m === "GET") {
    const row = await env.DB.prepare("SELECT * FROM captures WHERE id = ?").bind(Number(cap[1])).first();
    return row ? json(row) : fail(404, "No such capture.");
  }
  if (p === "/reextract" && m === "POST") {
    // Paged: a D1 result is limited to 50 MB, so send ?after=<last id>&limit=<n> until done is true.
    const after = Math.max(0, Math.floor(Number(url.searchParams.get("after")) || 0));
    const limit = Math.min(200, Math.max(1, Math.floor(Number(url.searchParams.get("limit")) || 50)));
    const { results } = await env.DB.prepare("SELECT id, firm, page_url, api_url, created_at, body FROM captures WHERE id > ?1 ORDER BY id LIMIT ?2").bind(after, limit).all<{
      api_url: string;
      created_at: string;
      id: number;
      firm: string;
      page_url: string;
      body: string;
    }>();
    let changed = 0;
    for (const c of results) {
      const parsed = parseJsonSafe(c.body);
      if (parsed === null) continue;
      const { patches, prices } = extract(parsed, c.page_url);
      const facts = readFacts(c.api_url, c.page_url, parsed);
      await saveFacts(env.DB, c.firm, facts, c.created_at);
      await saveCampaignDays(env.DB, c.firm, facts, c.created_at);
      await saveOrderPayments(env.DB, c.firm, readOrderPayments(c.api_url, c.page_url, parsed), c.created_at);
      await saveListings(env.DB, c.firm, readListings(c.page_url, parsed), c.created_at);
      changed += await applyPatches(env.DB, c.firm, patches);
      await savePackets(env.DB, c.firm, patches, c.created_at);
      await applyPrices(env.DB, c.firm, prices);
      await env.DB.prepare("UPDATE captures SET orders_found = ? WHERE id = ?").bind(patches.length, c.id).run();
    }
    const lastId = results.length ? results[results.length - 1]!.id : after;
    return json({ captures: results.length, ordersChanged: changed, lastId, done: results.length < limit });
  }
  if (p === "/orders" && m === "GET") {
    const firm = url.searchParams.get("firm");
    const { results } = await env.DB.prepare(
      `SELECT platform, firm, sub_order_id, sku, ${MASTER_OF_ORDER} AS master, product, size, price, status, dispatch_date, courier, dirty, updated_at
       FROM orders WHERE (?1 IS NULL OR firm = ?1) ORDER BY updated_at DESC LIMIT 200`,
    )
      .bind(firm)
      .all();
    return json({ orders: results });
  }
  return fail(404, "Unknown admin route.");
}

/* ---------------- entry ---------------- */

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    try {
      if (req.method === "OPTIONS") return new Response(null, { status: 204 });
      if (url.pathname === "/health") return json({ ok: true, service: "ecomm-sync", version: SERVER_VERSION });
      const page = url.pathname === "/" || url.pathname === "/admin" || url.pathname === "/admin/" ? ADMIN_HTML
        : url.pathname === "/board" || url.pathname === "/board/" ? BOARD_HTML
        : url.pathname === "/daily" || url.pathname === "/daily/" ? DAILY_HTML : null;
      if (page) {
        return new Response(page, {
          headers: {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store",
            "content-security-policy":
              `default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data: ${IMAGE_HOSTS.map((h) => `https://${h}`).join(" ")}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
            "x-content-type-options": "nosniff",
            "referrer-policy": "no-referrer",
          },
        });
      }
      // The barcode reader for browsers without their own; loaded only when the camera is used.
      if (url.pathname === "/zxing.js") {
        return new Response(ZXING_JS, {
          headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "public, max-age=86400", "x-content-type-options": "nosniff" },
        });
      }
      if (url.pathname.startsWith("/admin/api/")) return await handleAdminApi(req, env, url);
      if (url.pathname.startsWith("/api/")) return await handleExtensionApi(req, env, url);
      return fail(404, "Not found.");
    } catch (err) {
      if (err instanceof UserError) return fail(400, err.message);
      console.error(err);
      return fail(500, err instanceof Error ? err.message : "Server error.");
    }
  },

  async scheduled(event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      (async () => {
        await autoLinkSkus(env.DB).catch((e) => console.error(`Linking SKUs failed: ${e instanceof Error ? e.message : e}`));
        const results = await syncAll(env, "schedule");
        for (const r of results) if ("error" in r) console.error(`Sheet sync failed for ${r.firm}: ${r.error}`);
        // Old captures and sync history are removed once a day (the 21:00 UTC run, 2:30 AM India time), not every 15 minutes.
        const at = new Date(event.scheduledTime);
        if (at.getUTCHours() !== CLEANUP_HOUR_UTC || at.getUTCMinutes() >= 15) return;
        const cutoff = new Date(Date.now() - KEEP_CAPTURES_DAYS * 86_400_000).toISOString();
        const otherCutoff = new Date(Date.now() - KEEP_OTHER_CAPTURES_DAYS * 86_400_000).toISOString();
        await env.DB.prepare(
          `DELETE FROM captures WHERE created_at < ?1
             OR (created_at < ?2 AND page_url NOT LIKE 'https://supplier.meesho.com/%')`,
        )
          .bind(cutoff, otherCutoff)
          .run();
        await env.DB.prepare(`DELETE FROM sync_runs WHERE started_at < ? AND id NOT IN (${LATEST_RUN_IDS})`)
          .bind(new Date(Date.now() - KEEP_SYNC_RUNS_DAYS * 86_400_000).toISOString())
          .run();
        await cleanStaff(env.DB);
      })(),
    );
  },
} satisfies ExportedHandler<Env>;
