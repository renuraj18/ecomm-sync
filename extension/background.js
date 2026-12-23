// Background worker: gets its settings from the Ecomm Sync server, collects
// panel data from bridge.js, sends it to the server, and runs scheduled syncs
// that open the configured panel pages in a background tab.

import { PLATFORMS, platformOf } from "./platforms.js";

const PANEL = "https://supplier.meesho.com";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- stored state ---------- */

async function getState() {
  return chrome.storage.local.get(["server", "key", "firm", "device", "config", "storeId", "lastSync", "authError", "lastFullAt", "lastCommandId"]);
}
async function setState(patch) {
  await chrome.storage.local.set(patch);
}

async function serverFetch(path, init = {}) {
  const { server, key } = await getState();
  if (!server || !key) throw new Error("This browser is not paired. Open the extension settings to pair it.");
  // A dropped connection (the server restarting, say) is tried again, but only
  // for requests that are safe to repeat: reads, and captures, which the server
  // takes only once.
  const tries = !init.method || path === "/api/capture" ? 4 : 1;
  let res;
  for (let n = 1; !res; n++) {
    try {
      res = await fetch(server + path, {
        ...init,
        headers: { authorization: `Bearer ${key}`, ...(init.body ? { "content-type": "application/json" } : {}) },
      });
    } catch (e) {
      if (n >= tries) {
        const size = init.body ? `, ${Math.ceil(init.body.length / 1024)} KB` : "";
        throw new Error(`Couldn't reach the server (${init.method || "GET"} ${path}${size}): ${e.message}`);
      }
      await sleep(n * 3000);
    }
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    // Keep the key (the server may have been reset or be the wrong one); say so and offer to pair again.
    const msg = data.error || "The server no longer accepts this browser. Pair it again.";
    await setState({ authError: msg });
    throw new Error(msg);
  }
  if (!res.ok) throw new Error(data.error || `Server error ${res.status}.`);
  const { authError } = await chrome.storage.local.get("authError");
  if (authError) await chrome.storage.local.remove("authError");
  return data;
}

/* ---------- configuration from the server ---------- */

async function applyConfig(config) {
  await setState({ config, firm: config.firm, device: config.device });
  await scheduleAlarms(config);
}

async function refreshConfig() {
  const config = await serverFetch("/api/config");
  await applyConfig(config);
  return config;
}

/** Creates an alarm only when it is missing or its period changed, so check-ins don't keep pushing it back. */
async function ensureAlarm(name, periodInMinutes, delayInMinutes = periodInMinutes) {
  const current = await chrome.alarms.get(name);
  if (!current || current.periodInMinutes !== periodInMinutes) {
    await chrome.alarms.create(name, { periodInMinutes, delayInMinutes });
  }
}

async function scheduleAlarms(config) {
  if (config && config.active && config.autoSyncMinutes > 0) {
    await ensureAlarm("auto-sync", Math.max(10, config.autoSyncMinutes), 1);
  } else {
    await chrome.alarms.clear("auto-sync");
  }
  await ensureAlarm("check-in", 0.5);
}

/* ---------- check-in: report status, receive settings and admin commands ---------- */

async function buildReport(state) {
  const { progress } = await chrome.storage.local.get("progress");
  const last = state.lastSync;
  return {
    version: chrome.runtime.getManifest().version,
    configVersion: (state.config && state.config.configVersion) || "",
    running: Boolean(running),
    progress: running ? progress || null : null,
    lastSync: last ? { ...last, ordersSeen: (last.sent && last.sent.ordersSeen) || 0, pages: undefined, sent: undefined, sheet: undefined } : null,
    lastFullAt: state.lastFullAt || null,
  };
}

async function runCommand(command) {
  if (command.type === "stop") {
    if (running) stopRequested = true;
  } else if (!running) {
    runSync("admin", command.type === "full" ? "full" : "recent");
  }
}

async function doCheckIn() {
  const state = await getState();
  if (!state.key) return;
  const res = await serverFetch("/api/check-in", {
    method: "POST",
    body: JSON.stringify({ report: await buildReport(state), ack: state.lastCommandId || null }),
  });
  if (res.config) {
    await applyConfig(res.config);
    checkInAgain = true; // confirm straight away that the new settings arrived
  }
  const { command } = res;
  if (command && command.id !== (await getState()).lastCommandId) {
    // Remembered first, so a command never runs twice. The next check-in tells the server.
    await setState({ lastCommandId: command.id });
    await runCommand(command);
    checkInAgain = true;
  }
}

let checkingIn = null;
let checkInAgain = false;
/** One check-in at a time. A request made while one is in flight is sent right after it. */
function checkIn() {
  if (checkingIn) {
    checkInAgain = true;
    return checkingIn;
  }
  checkingIn = (async () => {
    try {
      do {
        checkInAgain = false;
        await doCheckIn();
      } while (checkInAgain);
    } catch (e) {
      console.warn("Check-in failed:", e.message);
    } finally {
      checkingIn = null;
    }
  })();
  return checkingIn;
}

/* ---------- captures ---------- */

let queue = [];
let flushTimer = null;
const seen = new Set();

async function hashText(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function addCapture(c) {
  const { key } = await getState();
  if (!key) return;
  const h = await hashText(c.text);
  // Meesho's ready list is sent every time, changed or not: it comes in parts, and the
  // server needs them all together to tell which orders have been picked up.
  const readyList = c.pageUrl.includes("/orders/ready-to-ship") && c.apiUrl.includes("/api/fulfillment/orders");
  // Stock, payment and ads figures too: each reading says what is current now.
  const figures =
    /\/api\/(services\/catalogManagement\/fetch(?!V2Search)|payouts\/payments\/|ads\/campaigns\/)/.test(c.apiUrl) || // Meesho
    /\/napi\/(listing\/listingsCountForStates|sfx\/getAllStates|payments\/fetch)|\/fed-ads\/api|\/myinventory\/gql|\/payments\/api\/|\/retrieveReport/.test(c.apiUrl);
  // Flipkart's order lists too: the server tells from them which open orders it has stopped listing.
  const orderList = c.pageUrl.includes("seller.flipkart.com/index.html#dashboard/my-orders") && c.text.includes('"filteredShipmentGroups"');
  const payouts = c.pageUrl.startsWith("https://seller.flipkart.com/") && c.text.includes("fetchPreviousPaymentTableData");
  if (seen.has(h) && !readyList && !figures && !orderList && !payouts) return;
  seen.add(h);
  if (seen.size > 2000) seen.clear();
  queue.push({ pageUrl: c.pageUrl, apiUrl: c.apiUrl, text: c.text });
  clearTimeout(flushTimer);
  flushTimer = setTimeout(() => flush().catch((e) => console.warn("Send failed:", e.message)), 2500);
}

let flushing = Promise.resolve({ stored: 0, ordersSeen: 0 });
let runOrdersSeen = 0; // order lines the server found during the current sync
function flush() {
  flushing = flushing.then(async () => {
    const totals = { stored: 0, ordersSeen: 0, ordersChanged: 0 };
    while (queue.length) {
      // Keep each request well under the server's limits.
      const batch = [];
      let size = 0;
      while (queue.length && batch.length < 20 && size < 4_000_000) {
        const c = queue.shift();
        size += c.text.length;
        batch.push(c);
      }
      try {
        const r = await serverFetch("/api/capture", { method: "POST", body: JSON.stringify({ captures: batch }) });
        totals.stored += r.stored || 0;
        totals.ordersSeen += r.ordersSeen || 0;
        totals.ordersChanged += r.ordersChanged || 0;
        if (running) {
          runOrdersSeen += r.ordersSeen || 0;
          await setProgress({ ordersSeen: runOrdersSeen });
        }
      } catch (e) {
        queue.unshift(...batch);
        throw e;
      }
    }
    return totals;
  });
  return flushing;
}

// Panel addresses carry the store id, e.g. /panel/v3/new/fulfillment/<store>/orders/pending.
const STORE_PATTERNS = [
  /\/fulfillment\/([A-Za-z0-9_-]{3,})(?:\/|$)/,
  /\/services\/([A-Za-z0-9_-]{3,})(?:\/|$)/,
  /\/panel\/v\d+\/new\/[a-z_-]+\/([A-Za-z0-9_-]{3,})(?:\/|$)/i,
];
const NOT_A_STORE = /^(orders?|returns?|claims?|inventory|home|root|dashboard|login|signin|catalog|payments?|settings|new)$/i;

function storeFromUrl(url) {
  try {
    const u = new URL(url);
    if (u.hostname !== "supplier.meesho.com") return null;
    for (const re of STORE_PATTERNS) {
      const m = u.pathname.match(re);
      if (m && !NOT_A_STORE.test(m[1])) return m[1];
    }
  } catch {
    /* not a URL */
  }
  return null;
}

async function rememberStore(storeId) {
  const { storeId: known, key, config } = await getState();
  if (known === storeId) return;
  await setState({ storeId });
  if (key && config && !config.storeId) {
    await serverFetch("/api/store", { method: "POST", body: JSON.stringify({ storeId }) }).catch(() => {});
  }
}

/**
 * Meesho sends a request for another seller's page to the signed-in account's
 * own pages, so a different store id in the address means the wrong login.
 */
function checkAccount(url, expected, firm) {
  const seen = storeFromUrl(url || "");
  if (seen && seen.toLowerCase() !== expected.toLowerCase()) {
    throw new Error(
      `This Chrome profile is signed in to a different Meesho account than ${firm} (store ${seen}, expected ${expected}). ` +
        `Sign in to ${firm}'s account in this profile and sync again. If ${expected} is wrong, change the store id on the admin page under Firms.`,
    );
  }
}

async function notePage(url) {
  const storeId = storeFromUrl(url);
  if (storeId) await rememberStore(storeId);
}

/**
 * Works out the store id without the person doing anything: first from any
 * Meesho tab already open, then by opening the panel in a background tab and
 * following where Meesho sends it.
 */
async function findStoreId() {
  const open = await chrome.tabs.query({ url: "https://supplier.meesho.com/*" });
  for (const t of open) {
    const s = storeFromUrl(t.url || "");
    if (s) return s;
  }
  const tab = await chrome.tabs.create({ url: PANEL + "/panel/v3/new/root/home", active: false });
  try {
    const deadline = Date.now() + 25_000;
    let lastUrl = "";
    while (Date.now() < deadline) {
      await wait(1000);
      const t = await chrome.tabs.get(tab.id).catch(() => null);
      if (!t) break;
      lastUrl = t.url || t.pendingUrl || "";
      const s = storeFromUrl(lastUrl);
      if (s) return s;
      const { storeId } = await getState(); // bridge.js may have reported it
      if (storeId) return storeId;
    }
    if (/login|signin|auth/i.test(lastUrl)) {
      throw new Error("Meesho is not signed in in this Chrome profile. Sign in to the supplier panel, then click Sync now.");
    }
    return null;
  } finally {
    chrome.tabs.remove(tab.id).catch(() => {});
  }
}

/* ---------- sync run ---------- */

let running = null;
let stopRequested = false;

class Stopped extends Error {
  constructor() {
    super("Stopped.");
  }
}

function checkStop() {
  if (stopRequested) throw new Stopped();
}

/** A wait that ends early when Stop is pressed. */
async function wait(ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    checkStop();
    await sleep(Math.min(250, end - Date.now()));
  }
  checkStop();
}

/** Progress the popup shows while a sync runs (kept in storage so the popup can reopen any time). */
async function setProgress(patch) {
  const { progress } = await chrome.storage.local.get("progress");
  await chrome.storage.local.set({ progress: { ...(progress || {}), ...patch, updatedAt: Date.now() } });
}
// During a sync: the data calls each panel page makes (addresses only), sent
// to the server so missing data (e.g. returns) can be traced to its source.
let syncTabId = null;
let pageCalls = [];

function noteCall(tabId, call) {
  if (tabId !== syncTabId || pageCalls.length > 300) return;
  const key = `${call.method} ${call.host}${call.path}`;
  if (!pageCalls.some((c) => `${c.method} ${c.host}${c.path}` === key)) pageCalls.push(call);
}

function waitForLoad(tabId, timeoutMs) {
  return new Promise((resolve) => {
    const done = () => {
      chrome.tabs.onUpdated.removeListener(listener);
      clearTimeout(timer);
      clearInterval(poll);
      resolve();
    };
    const listener = (id, info) => {
      if (id === tabId && info.status === "complete") done();
    };
    const timer = setTimeout(done, timeoutMs);
    const poll = setInterval(() => stopRequested && done(), 250);
    chrome.tabs.onUpdated.addListener(listener);
  });
}

async function setBadge(text, color) {
  await chrome.action.setBadgeText({ text });
  if (color) await chrome.action.setBadgeBackgroundColor({ color });
}

/* ---------- asking Meesho directly ---------- */

// The order lists the panel loads from one address, told apart by these values.
const ORDER_LISTS = { pending: 1, "ready-to-ship": 3, shipped: 4, cancelled: 5 };
const ORDERS_API = "/api/fulfillment/orders";
const SEARCH_API = "/api/services/catalogManagement/fetchV2SearchResults";
const PAYMENTS_API = "/api/payouts/payments/all-ui-data";

function orderListOf(path) {
  const type = (path.match(/\/orders\/([a-z-]+)\/?$/) || [])[1];
  return type && Object.hasOwn(ORDER_LISTS, type) ? { type, status: ORDER_LISTS[type] } : null;
}

/** Has the sync tab repeat one of its page's own reads. Never throws, except for Stop. */
async function repeatInTab(tabId, request) {
  const answer = chrome.tabs.sendMessage(tabId, { type: "repeat", ...request }).catch((e) => ({ ok: false, error: e.message }));
  const result = await Promise.race([answer, wait(120_000).then(() => null, () => null)]);
  checkStop();
  return result || { ok: false, error: "no answer from the page" };
}

/** The same account check as for page addresses, on the store the request was made for. */
function checkStore(seen, expected, firm) {
  if (seen) checkAccount(`${PANEL}/panel/v3/new/fulfillment/${encodeURIComponent(seen)}/`, expected, firm);
}

/**
 * What Meesho pays for each order: those with no payout day yet, the coming payouts, and past ones
 * not read before (the server says which). A list that can't be read is left for the next full sync.
 */
async function readMeeshoPayments(tabId, storeId, firm, pagesDone) {
  let lists = [];
  try {
    ({ lists } = await serverFetch("/api/meesho/payment-lists"));
  } catch (e) {
    console.warn(`Order payments: ${e.message}`);
    return;
  }
  const page = (list) => `${PANEL}/panel/v3/new/payouts/${encodeURIComponent(storeId)}/payments/payment-details/${list.status === "paid" ? 2 : 3}/${list.day}?tab=order-details&page=1`;
  let read = 0;
  for (const [i, list] of lists.entries()) {
    checkStop();
    await setProgress({ step: i + 1, total: lists.length, page: `Order payments ${i + 1} of ${lists.length}`, phase: list.day });
    if (i === 0) {
      await chrome.tabs.update(tabId, { url: page(list) });
      await waitForLoad(tabId, 30_000);
    }
    const r = await repeatInTab(tabId, { path: PAYMENTS_API, patch: list, waitMs: 12_000 });
    if (!r.ok) {
      console.warn(`Order payments, ${list.day}: ${r.error}`);
      if (r.refused || i === 0) break;
      continue;
    }
    checkStore(r.store, storeId, firm);
    await addCapture({ pageUrl: page(list), apiUrl: r.urls[0], text: r.texts[0] });
    read++;
    await wait(1000);
  }
  if (lists.length) pagesDone.push(`Order payments (${read} of ${lists.length} lists)`);
}

/* ---------- the sync tab ---------- */

// Pictures, video and fonts are not needed to read data: blocking them in the
// sync's own tab saves most of the work of drawing each page.
const LIGHT_RULE = 1;
async function lighten(tabId) {
  await chrome.declarativeNetRequest
    .updateSessionRules({
      removeRuleIds: [LIGHT_RULE],
      addRules: tabId === null ? [] : [{ id: LIGHT_RULE, priority: 1, action: { type: "block" }, condition: { tabIds: [tabId], resourceTypes: ["image", "media", "font"] } }],
    })
    .catch((e) => console.warn("Could not block pictures:", e.message));
}

/** A blank background tab with the rule already in place, so the first page is light too. */
async function openSyncTab() {
  const tab = await chrome.tabs.create({ url: "about:blank", active: false });
  await lighten(tab.id);
  return tab.id;
}

async function closeSyncTab(tabId) {
  await chrome.tabs.remove(tabId).catch(() => {});
  await lighten(null);
}

/* ---------- Flipkart and Amazon ---------- */

// Responses are held until the signed-in account is confirmed to be this
// firm's, and are only taken from the sync's own tab.
let reading = null; // { origin, tabId, confirmed, held }

function takeCapture(msg, tabId) {
  if (!reading || reading.tabId !== tabId || !msg.pageUrl.startsWith(reading.origin + "/")) return;
  if (reading.confirmed) addCapture(msg);
  else if (reading.held.length < 60) reading.held.push(msg);
}

/**
 * Amazon's order page holds the tracking number a label carries, and the order list does not.
 * Asks the open Amazon page for the page of each open order that has no tracking number yet.
 * The answers are kept like any other read; a refusal stops the rest.
 */
async function readAmazonTracking(tabId, pagesDone) {
  let ids = [];
  try {
    ({ ids } = await serverFetch("/api/amazon/needs-tracking"));
  } catch (e) {
    console.warn(`Amazon tracking numbers: ${e.message}`);
    return;
  }
  let got = 0;
  for (const id of ids) {
    checkStop();
    const r = await repeatInTab(tabId, { path: "/orders-api/order", patch: { id }, waitMs: 12_000 });
    if (!r.ok) {
      console.warn(`Amazon order ${id}: ${r.error}`);
      if (r.refused) break;
      continue;
    }
    await addCapture({ pageUrl: `https://sellercentral.amazon.in/orders-v3/order/${id}`, apiUrl: r.urls[0], text: r.texts[0] });
    got++;
    await wait(1000);
  }
  if (ids.length) pagesDone.push(`Amazon: tracking numbers (${got} of ${ids.length})`);
}

/** Lists the open page shows only in part, or not at all: asks the page for the whole of each. Gives the ones that failed. */
async function readAlso(tabId, page) {
  const failed = [];
  for (const { label, path, patch } of page.also || []) {
    checkStop();
    const { url } = await chrome.tabs.get(tabId);
    const r = await repeatInTab(tabId, { path, patch, waitMs: 8000 });
    for (const [i, text] of (r.texts || []).entries()) await addCapture({ pageUrl: url, apiUrl: r.urls[i], text });
    if (r.ok) continue;
    console.warn(`${label}: ${r.error}`);
    failed.push(label);
  }
  return failed;
}

/** Reads the first screen of a platform's pages for this kind of sync, in a tab of its own that is closed afterwards. */
async function readPlatform(platform, config, pagesDone, mode) {
  const pages = mode === "full" ? platform.pages : platform.pages.filter((p) => p.recent);
  const account = config[platform.accountKey];
  const seconds = Math.min(Math.max(config.pageWaitSeconds || 8, 5), 30);
  const tabId = await openSyncTab();
  reading = { origin: platform.origin, tabId, confirmed: false, held: [] };
  const missed = [];
  let read = 0;
  let direct = Boolean(platform.api); // off once the site turns a request down
  /** Asks for a page's list from the page already open. False: read the page instead. */
  async function askFor(page) {
    if (!direct || !page.list || !reading.confirmed) return false;
    await setProgress({ phase: "Asking for the list…" });
    const r = await repeatInTab(tabId, { path: platform.api, patch: page.list, waitMs: platform.prime ? 4000 : 12_000 });
    if (!r.ok) {
      console.warn(`${platform.name} ${page.label}: opening the page instead (${r.error}).`);
      if (r.refused) direct = false;
      return false;
    }
    for (const [i, text] of r.texts.entries()) await addCapture({ pageUrl: platform.origin + page.path, apiUrl: r.urls[i], text });
    pagesDone.push(`${platform.name}: ${page.label}`);
    read++;
    await wait(1000);
    return true;
  }
  try {
    for (const [i, page] of pages.entries()) {
      checkStop();
      await setProgress({ step: i + 1, total: pages.length, page: `${platform.name}: ${page.label}`, phase: "Opening page…" });
      if (await askFor(page)) continue;
      const origin = page.origin || platform.origin;
      // On another site nothing is kept until that site, too, shows this firm's account.
      if (page.origin) Object.assign(reading, { origin, confirmed: false, held: [] });
      await chrome.tabs.update(tabId, { url: origin + page.path });
      await waitForLoad(tabId, 15_000);
      await wait((page.seconds || seconds) * 1000);
      const tab = await chrome.tabs.get(tabId);
      if (tab.url && platform.choosing?.(tab.url)) {
        throw new Error(
          `${platform.name} is asking which account to use. Open Seller Central in this Chrome profile, choose "${account}" (India), then sync again.`,
        );
      }
      if (page.origin) {
        const shown = tab.url?.startsWith(origin + "/") && (await chrome.tabs.sendMessage(tabId, { type: "shows", text: account }).catch(() => null));
        if (!shown || !shown.found) {
          reading.held = [];
          missed.push(page.label);
          continue;
        }
        reading.confirmed = true;
        for (const held of reading.held.splice(0)) await addCapture(held);
      } else if (!tab.url || !platform.signedIn(tab.url)) {
        throw new Error(`${platform.name} is not signed in in this Chrome profile. Sign in and sync again.`);
      }
      if (!reading.confirmed) {
        const r = await chrome.tabs.sendMessage(tabId, { type: "shows", text: account }).catch(() => null);
        if (!r || !r.found) {
          throw new Error(
            `This Chrome profile is not showing the ${platform.name} account "${account}" for ${config.firm}. Sign in to that account, or correct the name on the admin page under Firms.`,
          );
        }
        reading.confirmed = true;
        for (const held of reading.held.splice(0)) await addCapture(held);
        if (direct && platform.prime) {
          await chrome.tabs.sendMessage(tabId, { type: "view", label: platform.prime }).catch(() => {});
          await wait(3000);
        }
        // The first list is asked for too, now the account is known: all of it, not one screen.
        if (await askFor(page)) continue;
      }
      let opened = true;
      for (const label of page.clicks || []) {
        checkStop();
        const r = await chrome.tabs.sendMessage(tabId, { type: "view", label }).catch(() => null);
        // "All" and "Order ID" are only there on some views.
        if ((!r || !r.clicked) && label !== "Order ID" && label !== "All") opened = false;
        await wait(3000);
      }
      if (!opened) {
        missed.push(page.label);
        continue;
      }
      await chrome.tabs.sendMessage(tabId, { type: "scroll", seconds: 4 }).catch(() => {});
      missed.push(...(await readAlso(tabId, page)));
      pagesDone.push(`${platform.name}: ${page.label}`);
      read++;
      await wait(1500); // a pause between pages keeps the computer responsive
    }
    await wait(2000);
    if (platform.id === "amazon" && direct) await readAmazonTracking(tabId, pagesDone);
  } finally {
    reading = null;
    await closeSyncTab(tabId);
  }
  if (missed.length) throw new Error(`${platform.name} pages that could not be opened: ${missed.join(", ")}.`);
  return read;
}

const MODE_LABEL = { recent: "Recent orders", full: "Full sync" };

/**
 * mode "recent": each page follows its recent-sync setting (all / top / skip).
 * mode "full": every page is read to the end.
 * mode "auto" (scheduled): full when the last full sync is older than
 * fullSyncEveryHours, otherwise recent.
 */
async function runSync(trigger, requestedMode = "recent") {
  if (running) return running;
  running = (async () => {
    // While syncing, check in often so the admin page shows progress and Stop acts quickly.
    const reporting = setInterval(checkIn, 5000);
    const started = new Date().toISOString();
    let tabId = null;
    const pagesDone = [];
    let mode = requestedMode === "full" ? "full" : "recent";
    const platforms = []; // how Flipkart and Amazon went, for the popup
    const warning = () => platforms.filter((p) => !p.ok).map((p) => p.error).join(" ") || null;
    stopRequested = false;
    runOrdersSeen = 0;
    await chrome.storage.local.set({
      progress: { running: true, trigger, mode, startedAt: Date.now(), step: 0, total: 0, page: "", phase: "Starting…", ordersSeen: 0 },
    });
    try {
      await setBadge("…", "#3c5f90");
      const config = await refreshConfig();
      checkStop();
      if (!config.active) throw new Error(`${config.firm} is paused on the admin page.`);
      if (requestedMode === "auto") {
        const { lastFullAt } = await getState();
        const hours = Number(config.fullSyncEveryHours) || 0;
        const due = hours > 0 && (!lastFullAt || Date.now() - Date.parse(lastFullAt) > hours * 3_600_000);
        mode = due ? "full" : "recent";
        await setProgress({ mode });
      }
      // Flipkart and Amazon are read first, so that a Meesho problem doesn't
      // stop them and their problems don't stop Meesho.
      for (const platform of PLATFORMS) {
        if (!config[platform.accountKey]) continue;
        try {
          platforms.push({ id: platform.id, ok: true, pages: await readPlatform(platform, config, pagesDone, mode) });
        } catch (e) {
          if (e instanceof Stopped) throw e;
          platforms.push({ id: platform.id, ok: false, error: e.message });
        }
      }
      const { storeId: seenStore } = await getState();
      let storeId = config.storeId || seenStore;
      if (!storeId) {
        await setProgress({ phase: "Finding your Meesho store id…" });
        storeId = await findStoreId();
        if (storeId) await rememberStore(storeId);
      }
      if (!storeId) {
        throw new Error(
          "Couldn't find your Meesho store id. Open the Meesho supplier panel's Orders page in this Chrome profile (reload it if it was already open), then click Sync now. Or enter the store id for this firm on the admin page under Firms.",
        );
      }
      // In a recent sync, pages set to "skip" are left for the full sync.
      const pages = config.pages
        .map((p) => ({ ...p, how: mode === "full" ? "all" : p.recent || "top" }))
        .filter((p) => p.how !== "skip");
      let total = pages.length;
      let direct = true; // off for the rest of this sync once Meesho turns a request down
      for (const [i, page] of pages.entries()) {
        checkStop();
        await setProgress({ step: i + 1, total, page: page.label, phase: "Opening page…" });
        const url = PANEL + page.path.replace("{store}", encodeURIComponent(storeId));
        // Order lists are asked for from the page already open (the first one is opened
        // for that). If that doesn't work, the list's page is read as before.
        const list = direct ? orderListOf(page.path) : null;
        if (list) {
          if (tabId === null) {
            tabId = await openSyncTab();
            await chrome.tabs.update(tabId, { url });
            await waitForLoad(tabId, 30_000);
            checkStop();
          }
          await setProgress({ phase: "Asking Meesho for the list…" });
          const r = await repeatInTab(tabId, { path: ORDERS_API, patch: list, all: page.how === "all", waitMs: 12_000 });
          if (r.ok) {
            checkStore(r.store, storeId, config.firm);
            for (const text of r.texts) await addCapture({ pageUrl: url, apiUrl: PANEL + ORDERS_API, text });
            pagesDone.push(page.label);
            await wait(1000);
            continue;
          }
          console.warn(`${page.label}: opening the page instead (${r.error}).`);
          if (r.refused) direct = false;
        }
        pageCalls = [];
        if (tabId === null) tabId = await openSyncTab();
        await chrome.tabs.update(tabId, { url });
        syncTabId = tabId;
        await waitForLoad(tabId, 30_000);
        checkStop();
        const tab = await chrome.tabs.get(tabId);
        if (!tab.url || !tab.url.startsWith(PANEL + "/panel")) {
          throw new Error("Meesho is not signed in in this Chrome profile. Sign in to the supplier panel and sync again.");
        }
        checkAccount(tab.url, storeId, config.firm);
        const scroll = config.scrollPages && page.how === "all";
        await setProgress({
          phase:
            page.how === "top"
              ? "Reading the first screen (newest orders)…"
              : scroll
                ? "Reading page (scrolling to load all rows)…"
                : "Reading page…",
        });
        if (page.how === "top") {
          await wait((config.firstScreenSeconds || 6) * 1000);
        } else if (scroll) {
          const scrolled = chrome.tabs
            .sendMessage(tabId, { type: "scroll", seconds: config.pageWaitSeconds })
            .catch(() => sleep(config.pageWaitSeconds * 1000));
          // Stop ends the wait even while the page is still scrolling.
          await Promise.race([scrolled, wait(config.pageWaitSeconds * 1000 + 5000).catch(() => {})]);
          await wait(1500);
        } else {
          await wait(config.pageWaitSeconds * 1000);
        }
        const after = await chrome.tabs.get(tabId).catch(() => null);
        checkAccount(after && after.url, storeId, config.firm); // Meesho can redirect after the page loads
        pagesDone.push(page.label);
        await addCapture({
          pageUrl: (after && after.url) || url,
          apiUrl: "extension:requests-seen",
          text: JSON.stringify({ requestsSeen: pageCalls, page: page.label, at: new Date().toISOString().slice(0, 16) }),
        });
      }

      // Meesho's order lists carry no price, so read it from the inventory
      // search page. Only for new orders (not in the sheet yet): orders already
      // in the sheet keep their price and only their status is updated. The
      // list is asked for after this sync's orders reach the server, so new
      // orders get their price before they are first written. Same in full
      // and recent syncs.
      let priceSkus = [];
      if (config.priceSearchPath) {
        await setProgress({ phase: "Sending orders to the server…" });
        await wait(2000); // let the last responses arrive
        clearTimeout(flushTimer);
        await flush();
        checkStop();
        priceSkus = (await serverFetch("/api/price-lookups").catch(() => ({ skus: [] }))).skus || [];
        total = pages.length + priceSkus.length;
      }
      const looked = [];
      for (const [i, sku] of priceSkus.entries()) {
        checkStop();
        await setProgress({
          step: pages.length + i + 1,
          total,
          page: `Looking up prices ${i + 1} of ${priceSkus.length}`,
          phase: sku,
        });
        const url =
          PANEL +
          config.priceSearchPath.replace("{store}", encodeURIComponent(storeId)).replace("{sku}", encodeURIComponent(sku));
        // The first search is opened as a page; the rest repeat the request it made.
        let r = null;
        if (direct && tabId !== null) {
          r = await repeatInTab(tabId, { path: SEARCH_API, patch: { query: sku } });
          if (r.refused) direct = false;
        }
        if (r && r.ok) {
          await addCapture({ pageUrl: url, apiUrl: PANEL + SEARCH_API, text: r.texts[0] });
          await wait(1000);
        } else {
          if (tabId === null) tabId = await openSyncTab();
          await chrome.tabs.update(tabId, { url });
          syncTabId = tabId;
          await waitForLoad(tabId, 30_000);
          await wait((config.priceWaitSeconds || 5) * 1000);
        }
        looked.push(sku);
        // Noted one at a time, so a stopped or failed sync doesn't search it again.
        await serverFetch("/api/price-lookups", { method: "POST", body: JSON.stringify({ skus: [sku] }) }).catch(() => {});
      }
      if (looked.length) pagesDone.push(`${looked.length} price lookups`);

      if (mode === "full" && direct && tabId !== null) {
        // The payout days just read must reach the server first: they decide which lists are asked for.
        clearTimeout(flushTimer);
        await flush();
        syncTabId = null;
        await readMeeshoPayments(tabId, storeId, config.firm, pagesDone);
      }

      await setProgress({ phase: "Sending data to the server…" });
      await wait(3000); // let the last responses arrive
      clearTimeout(flushTimer);
      const sent = await flush();
      checkStop();
      await setProgress({ phase: "Writing to the Google Sheet…" });
      const sheet = await serverFetch("/api/sync", { method: "POST" });
      const lastSync = { at: started, trigger, mode, ok: true, pages: pagesDone, sent, sheet, platforms, warning: warning() };
      await setState(mode === "full" ? { lastSync, lastFullAt: started } : { lastSync });
      await setBadge("", null);
      return lastSync;
    } catch (e) {
      if (e instanceof Stopped) {
        // Keep what was already read; skip the sheet write.
        clearTimeout(flushTimer);
        const sent = await flush().catch(() => null);
        const lastSync = {
          at: started,
          trigger,
          mode,
          ok: false,
          stopped: true,
          platforms,
          pages: pagesDone,
          sent,
          error: `Stopped by you after ${pagesDone.length} page${pagesDone.length === 1 ? "" : "s"}. What was read is saved on the server; the sheet wasn't written.`,
        };
        await setState({ lastSync });
        await setBadge("", null);
        return lastSync;
      }
      const lastSync = { at: started, trigger, mode, ok: false, pages: pagesDone, error: `Meesho: ${e.message}`, platforms, warning: warning() };
      await setState({ lastSync });
      await setBadge("!", "#b42318");
      return lastSync;
    } finally {
      if (tabId !== null) closeSyncTab(tabId);
      syncTabId = null;
      running = null;
      stopRequested = false;
      await setProgress({ running: false, phase: "" });
      clearInterval(reporting);
      checkIn(); // report the result straight away
    }
  })();
  return running;
}

/* ---------- wiring ---------- */

lighten(null); // clear a rule left behind if Chrome closed during a sync

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (!msg || typeof msg !== "object") return false;
  if (msg.type === "capture" && sender.tab && typeof msg.text === "string") {
    if (typeof msg.pageUrl !== "string") return false;
    if (msg.pageUrl.startsWith(PANEL + "/")) addCapture(msg);
    else if (platformOf(msg.pageUrl)) takeCapture(msg, sender.tab.id);
    return false;
  }
  if (msg.type === "seen" && sender.tab && msg.call && typeof msg.call.path === "string") {
    noteCall(sender.tab.id, msg.call);
    return false;
  }
  if (msg.type === "page" && sender.tab && typeof msg.url === "string") {
    notePage(msg.url);
    return false;
  }
  // The rest come from the popup and settings page only.
  if (sender.id !== chrome.runtime.id || sender.tab) return false;
  if (msg.type === "syncNow") {
    runSync("manual", msg.mode === "full" ? "full" : "recent"); // the popup follows progress through storage
    reply({ started: true });
    return false;
  }
  if (msg.type === "stop") {
    if (running) stopRequested = true;
    reply({ stopping: Boolean(running) });
    return false;
  }
  if (msg.type === "paired") {
    refreshConfig().then(() => {
      checkIn();
      reply({ ok: true });
    }, (e) => reply({ ok: false, error: e.message }));
    return true;
  }
  if (msg.type === "status") {
    (async () => {
      const state = await getState();
      let server = null;
      let error = null;
      if (state.key) {
        try {
          server = await serverFetch("/api/status");
        } catch (e) {
          error = e.message;
        }
      }
      const st = await getState();
      reply({ paired: Boolean(st.key), running: Boolean(running), state: st, server, error });
    })();
    return true;
  }
  return false;
});

/** Quiet hours in IST, as set on the admin page. The window may run past midnight. */
function inQuietHours(nowMs, from, to) {
  if (from == null || to == null || from === to) return false;
  const hour = new Date(nowMs + 330 * 60_000).getUTCHours();
  return from < to ? hour >= from && hour < to : hour >= from || hour < to;
}

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === "auto-sync") {
    const { config } = await getState();
    if (config && inQuietHours(Date.now(), config.quietFromHour, config.quietToHour)) return;
    runSync("schedule", "auto");
  }
  if (alarm.name === "check-in") checkIn();
});

/** On install, update and browser start: make sure check-ins are scheduled, then check in. */
async function wake() {
  const { key, config } = await getState();
  if (!key) return false;
  await chrome.alarms.clear("config"); // replaced by check-ins
  await scheduleAlarms(config);
  await checkIn();
  return true;
}
chrome.runtime.onInstalled.addListener(async () => {
  if (!(await wake())) chrome.runtime.openOptionsPage();
});
chrome.runtime.onStartup.addListener(wake);
