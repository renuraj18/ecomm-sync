// Runs inside the Meesho, Flipkart and Amazon seller pages (main world).
// Copies the JSON the page loads for itself and hands it to bridge.js. It never clicks anything.
// A sync can also ask it to repeat the page's own order list requests (and Meesho's price
// search), all of which only read, so every page doesn't have to be opened. Customer details
// are removed before the data leaves the page.
(() => {
  if (window.__sellerDeskHook) return;
  window.__sellerDeskHook = true;

  const MAX_CHARS = 1_400_000;
  // Only responses that look like orders, returns, claims, inventory, payout or ads figures.
  const RELEVANT = /sub_?order|suborder|awb|return|claim|ticket|sku|meesho_price|supplier_price|all_stock|activation_pending|daywisePayments|netAmount|total_ads_cost|total_budget_utilized|campaign_id/i;
  // Keys whose values (and everything under them) are dropped.
  const PII = /customer|buyer|recipient|consignee|receiver|address|phone|mobile|email|pincode|pin_code|zipcode|landmark|gstin|contact|bank|ifsc|(^|_)upi|(^|_)pan(_?no|_?number)?$|aadhaar|(^|_)otp($|_)|token|password|session|cookie|transaction|transfer_?id|neft|(^|_)utr|account_?(group_?id|holder|number|tail)|settlement_?group|global_?account|trace/i;

  const site = location.hostname === "seller.flipkart.com" ? "flipkart" : /^(sellercentral|advertising)\.amazon\.in$/.test(location.hostname) ? "amazon" : "meesho";
  // Flipkart and Amazon name buyers in more ways: drop these too, on those sites only.
  const NAME_PII = /first_?name|last_?name|full_?name|user_?name|^name_?on|^city$|consumer|shipping_?to|ship_?to/i;
  const OTHER_RELEVANT = /order_?id|order_?item|shipment|asin|claim|return|listings_count|all_inventory|bifurcation_summary_list|campaignList|listingsV2|financialEventGroups|accountGroup|campaignName|fetchPreviousPaymentTableData/i;
  // Calls on those sites that never hold orders.
  const NOISE = /\/trim\/|\/mons\/|weblab|\/homepage\/|account-switcher|\/i18n\/|\/prefs\/|manifest-v3|batch-events|getQuestionnaire|riddler|get-locations|snoopy|metrics|telemetry|\/events?\b|\/track\b|\/log(ging)?\b/i;

  /** Decided from the address alone, before a response is read. */
  function wanted(url) {
    try {
      const u = new URL(url, location.href);
      if (/\.(js|css|html?|png|jpe?g|gif|svg|webp|woff2?|ico|map)$/i.test(u.pathname) && site !== "amazon") return false;
      if (site === "flipkart") return u.hostname === location.hostname && /^\/(napi|orchestrator|fed-ads)\//.test(u.pathname) && !NOISE.test(u.pathname);
      if (site === "amazon") return u.hostname === location.hostname && !NOISE.test(u.pathname) && !/\.(js|css|png|jpe?g|gif|svg|webp|woff2?|ico|map)$/i.test(u.pathname);
      return (u.hostname === "meesho.com" || u.hostname.endsWith(".meesho.com")) && !SKIP.test(u.pathname);
    } catch {
      return false;
    }
  }

  // Reading a response is left until the page is idle, so it never competes with drawing it.
  const idle = (fn) => (window.requestIdleCallback ? window.requestIdleCallback(fn, { timeout: 1500 }) : setTimeout(fn, 50));

  // Long ids (e.g. 357119381779228288) lose digits as JS numbers, so quote them first.
  function parseSafe(text) {
    try {
      return JSON.parse(text.replace(/([:\[,]\s*)(-?\d{16,})(?=\s*[,\]}])/g, '$1"$2"'));
    } catch {
      return undefined;
    }
  }

  function redact(node, depth) {
    if (depth > 20 || node === null || typeof node !== "object") return node;
    if (Array.isArray(node)) return node.map((n) => redact(n, depth + 1));
    const out = {};
    for (const [k, v] of Object.entries(node)) {
      if (PII.test(k) || (site !== "meesho" && NAME_PII.test(k))) continue;
      // Flipkart's payment list puts a bank reference number where an amount would be.
      if (site === "flipkart" && (k === "prepaid" || k === "postpaid") && /^\d{7,}$/.test(v)) continue;
      out[k] = redact(v, depth + 1);
    }
    return out;
  }

  // Panel settings and housekeeping calls that never hold orders: not worth storing.
  const SKIP = /\/supplier\/config|prefetch-supply-data|fetchLabelDownloadHistory|fetchClaimsOverview|\/notifications?\b|\/analytics|\/events?\b|\/log(ging)?\b/i;

  // Address only (no query string, no contents), so the server can show which calls a page makes.
  function seen(apiUrl, info) {
    try {
      const u = new URL(apiUrl, location.href);
      if (/\.(js|css|png|jpe?g|gif|svg|webp|woff2?|ico|map)$/i.test(u.pathname)) return;
      window.postMessage(
        { __sellerDesk: "seen", host: u.hostname, path: u.pathname.slice(0, 200), ...info },
        location.origin,
      );
    } catch {
      /* ignore */
    }
  }

  function handle(apiUrl, text, info) {
    idle(() => {
      try {
        const size = typeof text === "string" ? text.length : 0;
        const start = size ? text.slice(0, 20).trimStart()[0] : "";
        const json = start === "{" || start === "[";
        const usable = json && size >= 20 && size <= MAX_CHARS;
        const relevant = usable && (RELEVANT.test(text) || (site !== "meesho" && OTHER_RELEVANT.test(text)));
        seen(apiUrl, { ...info, size, json, relevant });
        if (!relevant) return;
        const parsed = parseSafe(text);
        if (parsed === undefined) return;
        window.postMessage(
          { __sellerDesk: "capture", apiUrl: String(apiUrl).slice(0, 500), text: JSON.stringify(redact(parsed, 0)) },
          location.origin,
        );
      } catch {
        /* never break the page */
      }
    });
  }

  /* ---------- repeating the page's own reads ---------- */

  const ORDERS = "/api/fulfillment/orders";
  const SEARCH = "/api/services/catalogManagement/fetchV2SearchResults";
  const AMAZON_ORDERS = "/orders-api/search";
  const AMAZON_LISTS = ["unshipped", "shipped", "canceled"];
  // One order's page data: the tracking number a label carries. Asked for by id, never learned from a page.
  const AMAZON_DETAIL = "/orders-api/order";
  // Amazon pays online and cash on delivery orders apart, and its page lists only one of the two.
  const AMAZON_PAYOUTS = "/payments/api/groups/";
  const AMAZON_ACCOUNTS = "/payments/api/account-types";
  // Flipkart serves everything from one address: only this query on it is ever repeated.
  const FK_API = "/orchestrator/graphql";
  const FK_QUERY = "GetShipmentListByOrderId";
  // Flipkart's Returns and Order-wise settlements screens: each list is one query on this address.
  const FK_SCREENS = "/napi/graphql";
  const FK_SCREEN_QUERIES = { returns: "returns_getReturnsV2", settlements: "TransactionPage_getTransactionsTableData" };
  // What Amazon charged and refunded on each order.
  const AMAZON_EVENTS = "/payments/api/events-view";
  // The list on Amazon's SAFE-T claims page. It answers with a piece of the page, not with data.
  const AMAZON_CLAIMS = "/safet-claims/list/claim-list";
  // Meesho's list of orders in one payout, or not in a payout yet, with the amount paid for each.
  const PAYMENTS = "/api/payouts/payments/all-ui-data";
  const FK_LISTS = ["pendingToAccept", "pendingToPack", "pendingToDispatch", "inTransit", "pendingService", "completed"];
  // The only calls ever repeated on each site, and the only values that may be changed.
  const REPEATABLE = {
    meesho: { [ORDERS]: ["type", "status"], [SEARCH]: ["query"], [PAYMENTS]: ["day", "status"] },
    amazon: { [AMAZON_ORDERS]: ["orderStatus"], [AMAZON_DETAIL]: [], [AMAZON_PAYOUTS]: [], [AMAZON_EVENTS]: [], [AMAZON_CLAIMS]: [] },
    flipkart: { [FK_API]: ["status"], [FK_SCREENS]: ["list"] },
  }[site];
  const MAX_PAGES = 100;
  const PAUSE_MS = 1000;
  const templates = {}; // path -> the page's own last good request; never leaves the page
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function repeatablePath(url) {
    try {
      const u = new URL(url, location.href);
      if (u.origin !== location.origin || !Object.hasOwn(REPEATABLE, u.pathname)) return null;
      // Amazon uses this address for other lists too: only learn from an Easy Ship one.
      if (site === "amazon" && !(u.searchParams.get("program") === "easyship" && AMAZON_LISTS.includes(u.searchParams.get("orderStatus")))) return null;
      return u.pathname;
    } catch {
      return null;
    }
  }

  function remember(path, request) {
    try {
      const { url, method, headers, body } = request;
      if (site === "amazon") templates[path] = { url: new URL(url, location.href).href, method, headers, body };
      else if (site === "flipkart") {
        const sent = JSON.parse(body);
        if (path === FK_SCREENS) {
          if (Object.values(FK_SCREEN_QUERIES).includes(sent.operationName) && /^\s*query\b/.test(sent.query)) templates[sent.operationName] = { headers, body: sent };
          return;
        }
        if (sent.operationName !== FK_QUERY || !/^\s*query\b/.test(sent.query) || !sent.variables.input.shipmentParams) return;
        templates[path] = { headers, body: sent };
      } else templates[path] = { headers, body: JSON.parse(body) };
    } catch {
      /* not something that can be repeated */
    }
  }

  async function send(url, method, headers, body) {
    const res = await origFetch.call(window, url, { method, headers, body, credentials: "include", signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return { error: `the site answered ${res.status}` };
    const parsed = parseSafe(await res.text());
    return parsed ? { parsed } : { error: "the site did not answer with data" };
  }

  /** Amazon pages by offset. A whole list in one answer is what tells the server which orders were picked up. */
  async function repeatAmazon(own, orderStatus) {
    if (!AMAZON_LISTS.includes(orderStatus)) return { ok: false, error: "not allowed" };
    const url = new URL(own.url);
    url.searchParams.set("orderStatus", orderStatus);
    url.searchParams.set("limit", "100");
    if (orderStatus === "shipped") url.searchParams.set("subtab", "handover-ready");
    else url.searchParams.delete("subtab");
    const texts = [];
    const urls = [];
    let got = 0;
    for (let n = 0; n < MAX_PAGES; n++) {
      if (n) await sleep(PAUSE_MS);
      url.searchParams.set("offset", String(got));
      const { parsed, error } = await send(url.href, own.method, own.headers, own.body);
      if (error) return { ok: false, refused: true, error };
      if (!Array.isArray(parsed.orders) || typeof parsed.total !== "number") return { ok: false, error: "the order list looks different" };
      texts.push(JSON.stringify(redact(parsed, 0)));
      urls.push(url.href);
      got += parsed.orders.length;
      if (got >= parsed.total) break;
      if (!parsed.orders.length) return { ok: false, error: `the list stopped at ${got} of ${parsed.total}` };
    }
    return { ok: true, texts, urls };
  }

  /** A whole Flipkart order tab: the page's list query without its screen filters (courier, "today"). */
  async function repeatFlipkart(own, status) {
    if (!FK_LISTS.includes(status)) return { ok: false, error: "not allowed" };
    const body = JSON.parse(JSON.stringify(own.body));
    const input = body.variables.input;
    input.status = status;
    for (const key of Object.keys(input.shipmentParams)) {
      if (key !== "seller_id" && key !== "location_id") input.shipmentParams[key] = null;
    }
    input.timestamp = new Date(Date.now() + 19_800_000).toISOString().replace("Z", "+05:30"); // now, in India
    const texts = [];
    const urls = [];
    let got = 0;
    for (let n = 0; n < MAX_PAGES; n++) {
      if (n) await sleep(PAUSE_MS);
      input.paginationInput = { pageNum: n + 1, pageSize: 100 };
      const { parsed, error } = await send(FK_API, "POST", own.headers, JSON.stringify(body));
      if (error) return { ok: false, refused: true, error };
      const found = parsed.data && parsed.data.filteredShipmentGroups;
      if (!found || !Array.isArray(found.shipmentGroups) || !found.pageInfo) return { ok: false, error: "the order list looks different" };
      texts.push(JSON.stringify(redact(parsed, 0)));
      urls.push(new URL(FK_API, location.href).href);
      got += found.shipmentGroups.reduce((sum, g) => sum + ((g.shipments && g.shipments.length) || 0), 0);
      if (!found.pageInfo.hasMore) {
        const total = Number(found.pageInfo.total) || 0;
        return got >= total ? { ok: true, texts, urls } : { ok: false, error: `the list stopped at ${got} of ${total}` };
      }
    }
    return { ok: false, error: "the list did not end" };
  }

  /** One order's page data, asked for by its id with the headers of the page's own order list. */
  async function repeatAmazonDetail(id, waitMs) {
    if (!/^\d{3}-\d{7}-\d{7}$/.test(String(id))) return { ok: false, error: "not an order id" };
    for (const end = Date.now() + (Number(waitMs) || 0); !templates[AMAZON_ORDERS] && Date.now() < end; ) await sleep(250);
    const own = templates[AMAZON_ORDERS];
    if (!own) return { ok: false, error: "the page has not made this request" };
    const url = new URL(`${AMAZON_DETAIL}/${id}`, location.origin).href;
    const { parsed, error } = await send(url, "GET", own.headers, undefined);
    if (error) return { ok: false, refused: true, error };
    return { ok: true, texts: [JSON.stringify(redact(parsed, 0))], urls: [url] };
  }

  /**
   * The payouts of every payout type (about three months). Amazon goes on showing the type last
   * asked for, so the seller's own one is asked for last.
   */
  async function repeatAmazonPayouts() {
    const accounts = await send(AMAZON_ACCOUNTS, "GET", {}, undefined);
    if (accounts.error) return { ok: false, refused: true, error: accounts.error };
    const own = accounts.parsed.preferredAccountType;
    const types = (accounts.parsed.displayableAccountTypes || []).map((t) => t.accountType).filter((t) => /^[A-Z_]{2,40}$/.test(t));
    if (!types.length) return { ok: false, error: "the payout types look different" };
    const texts = [];
    const urls = [];
    let failed = null;
    for (const type of types.sort((a, b) => (a === own) - (b === own))) {
      await sleep(PAUSE_MS);
      const url = new URL(`${AMAZON_PAYOUTS}?accountType=${type}&includeSummary=true&limit=15`, location.origin).href;
      const { parsed, error } = await send(url, "GET", {}, undefined);
      const groups = parsed && parsed.financialEventGroups;
      if (error || !Array.isArray(groups) || groups.some((g) => !g.accountGroup || g.accountGroup.accountType !== type)) {
        failed = error || "the payout list looks different";
        continue; // still ask for the seller's own type last
      }
      texts.push(JSON.stringify(redact(parsed, 0)));
      urls.push(url);
    }
    return { ok: !failed, error: failed, texts, urls };
  }

  /** All of Flipkart's returns, or what was settled on every order, for the dates the page itself asked for. */
  async function repeatFlipkartScreen(list, waitMs) {
    if (!Object.hasOwn(FK_SCREEN_QUERIES, list)) return { ok: false, error: "not allowed" };
    const query = FK_SCREEN_QUERIES[list];
    for (const end = Date.now() + (Number(waitMs) || 0); !templates[query] && Date.now() < end; ) await sleep(250);
    const own = templates[query];
    if (!own) return { ok: false, error: "the page has not made this request" };
    const body = JSON.parse(JSON.stringify(own.body));
    const url = new URL(FK_SCREENS, location.href).href;
    const texts = [];
    const rows = [];
    let got = 0;
    for (let n = 0; n < MAX_PAGES; n++) {
      if (n) await sleep(PAUSE_MS);
      if (list === "returns") body.variables.pagination = { ...body.variables.pagination, starting_page: String(n + 1), page_size: "100" };
      else Object.assign(body.variables, { token: got, size: 100 });
      const { parsed, error } = await send(FK_SCREENS, "POST", own.headers, JSON.stringify(body));
      if (error) return { ok: false, refused: true, error };
      if (list === "returns") {
        const found = parsed.data && parsed.data.response;
        if (!found || !Array.isArray(found.return_item_list)) return { ok: false, error: "the returns list looks different" };
        texts.push(JSON.stringify(redact(parsed, 0)));
        got += found.return_item_list.length;
        if (got >= Number(found.count)) return { ok: true, texts, urls: texts.map(() => url) };
        if (!found.return_item_list.length) return { ok: false, error: `the list stopped at ${got} of ${found.count}` };
      } else {
        const found = parsed.data && parsed.data.getTransactionTableData;
        if (!found || !Array.isArray(found.transactions)) return { ok: false, error: "the settlements list looks different" };
        for (const t of found.transactions) {
          const f = Object.fromEntries((t.fields || []).map((x) => [x.key, x.value]));
          rows.push({ orderId: f.order_id, status: f.order_status, kind: f.description, settled: Number(f.settlement_value) });
        }
        got += found.transactions.length;
        // Sent as one list: an order with several items must be added up from all of them. The time
        // keeps the server from skipping an unchanged list, whose orders may only now be known as returns.
        if (!found.is_next) return { ok: true, texts: [JSON.stringify({ orderSettlements: rows, at: Date.now() })], urls: [url] };
        if (!found.transactions.length) return { ok: false, error: `the list stopped at ${got}` };
      }
    }
    return { ok: false, error: "the list did not end" };
  }

  /**
   * Amazon's payment entries of the last 90 days that belong to an order: only the kind, day, product
   * amount and fees of each. All or nothing, as an order's charge is added up from several entries.
   */
  async function repeatAmazonEvents() {
    const from = Date.now() - 90 * 86_400_000;
    const url = new URL(AMAZON_EVENTS, location.origin);
    url.search = new URLSearchParams({ limit: "50", accountType: "ALL", fiqlFiltersString: `(startTimestamp==${from})`, sortType: "DESC" });
    const rows = [];
    let got = 0;
    for (let n = 1; n <= MAX_PAGES; n++) {
      if (n > 1) await sleep(PAUSE_MS / 2);
      url.searchParams.set("offset", String(n)); // a page number, not a row
      const { parsed, error } = await send(url.href, "GET", {}, undefined);
      if (error) return { ok: false, refused: true, error };
      const total = parsed.tableMetadata && parsed.tableMetadata.numberOfRows;
      if (!Array.isArray(parsed.tableRows) || typeof total !== "number") return { ok: false, error: "the payment entries look different" };
      for (const row of parsed.tableRows) {
        const cell = Object.fromEntries((row.tableCells || []).map((c) => [c.columnIdentifier, c.value || {}]));
        // Some entries, such as a shipping fee given back, hold their texts as a list of lines.
        const words = (key) => { const v = cell[key] || {}; return String(v.textContent || (v.multilineContent || []).map((l) => l.textContent).join(" ")).trim(); };
        const orderId = words("ORDER_ID");
        if (!/^\d{3}-\d{7}-\d{7}$/.test(orderId)) continue;
        const amount = (key) => Number(cell[key] && cell[key].currency && cell[key].currency.amount) || 0;
        rows.push({ orderId, kind: words("TRANSACTION_TYPE"), at: (cell.POSTED_DATE || {}).dateEpochMillis, goods: amount("PRODUCT_CHARGES"), fees: amount("FEES_TOTAL") });
      }
      got += parsed.tableRows.length;
      if (got >= total) return { ok: true, texts: [JSON.stringify({ orderCharges: rows, from })], urls: [url.href] };
      if (!parsed.tableRows.length) return { ok: false, error: `the list stopped at ${got} of ${total}` };
    }
    return { ok: false, error: "the list did not end" };
  }

  /** Amazon's SAFE-T claims of the last 90 days: the page opens on the last 30. Messages and photos are left out. */
  async function repeatAmazonClaims() {
    const url = new URL(AMAZON_CLAIMS, location.origin).href;
    const body = new URLSearchParams({
      dateFilterType: "CLAIM_DATE", dateFilterValue: "90", startDate: "", endDate: "", currentView: "all", fulfillmentChannelFilter: "ALL",
      claimTypeFilter: "ALL", fbaTypeFilter: "removals", sortBy: "CLAIM_DATE", sortOrder: "DESCENDING", pageSize: "100",
    }).toString();
    const headers = { "content-type": "application/x-www-form-urlencoded; charset=UTF-8", "x-requested-with": "XMLHttpRequest" };
    const res = await origFetch.call(window, url, { method: "POST", headers, body, credentials: "include", signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return { ok: false, refused: true, error: `the site answered ${res.status}` };
    // Parsed apart from the page: nothing in it is loaded, run or shown.
    const found = new DOMParser().parseFromString(await res.text(), "text/html");
    const tidy = (node) => (node ? node.textContent.replace(/\s+/g, " ").trim() : "");
    const claims = [...found.querySelectorAll('[id^="claim-content-wrapper-"]')].map((box) => {
      const row = {};
      for (const tr of box.querySelectorAll("table.a-lineitem tr")) {
        const [name, value] = tr.children;
        if (name && value) row[tidy(name).replace(/:$/, "").toLowerCase()] = tidy(value);
      }
      const text = tidy(box);
      return {
        orderId: (text.match(/\d{3}-\d{7}-\d{7}/) || [""])[0], claimId: row["safe-t claim id"], status: tidy(box.querySelector(".a-row .a-span3 .a-text-bold")),
        raised: tidy(box.querySelector(".a-row .a-span2")), decided: (text.match(/Date (?:granted|denied|closed) (\w{3}, \w{3} \d{1,2}, \d{4})/i) || [])[1] || null,
        product: row.product, qty: row.quantity, reason: row.reason, asked: row["claim amount"], paid: row["reimbursement amount"],
      };
    });
    if (!claims.length && !/did not find any results/i.test(tidy(found.body))) return { ok: false, error: "the claims list looks different" };
    if (claims.some((c) => !c.orderId || !c.status)) return { ok: false, error: "a claim looks different" };
    return { ok: true, texts: [JSON.stringify({ safetClaims: claims })], urls: [url] };
  }

  /**
   * What Meesho pays for each order of one payout day, or of those with no day yet ("unscheduled").
   * All or nothing: a day read in part would never be read again.
   */
  async function repeatMeeshoPayments({ day, status } = {}, waitMs) {
    if (!/^(unscheduled|\d{4}-\d{2}-\d{2})$/.test(String(day)) || !["pending", "paid"].includes(status)) return { ok: false, error: "not allowed" };
    for (const end = Date.now() + (Number(waitMs) || 0); !templates[PAYMENTS] && Date.now() < end; ) await sleep(250);
    const own = templates[PAYMENTS];
    if (!own || !own.body.payment_request) return { ok: false, error: "the page has not made this request" };
    const rows = [];
    let got = 0;
    for (let n = 0; n < MAX_PAGES; n++) {
      if (n) await sleep(PAUSE_MS);
      const body = { ...own.body, date: day, payment_request: { ...own.body.payment_request, offset: got, status } };
      const { parsed, error } = await send(PAYMENTS, "POST", own.headers, JSON.stringify(body));
      if (error) return { ok: false, refused: true, error };
      const found = parsed.supplier_payout_response;
      if (!found || !Array.isArray(found.payoutUIList) || typeof found.count !== "number") return { ok: false, error: "the payment list looks different" };
      for (const o of found.payoutUIList) {
        rows.push({ subOrderNum: o.subOrderNum, liveOrderStatus: o.liveOrderStatus, netAmount: o.netAmount, claim: o.claim, compensation: o.compensation });
      }
      got += found.payoutUIList.length;
      if (got >= found.count) {
        return { ok: true, texts: [JSON.stringify({ orderPayments: rows, day, status })], urls: [new URL(PAYMENTS, location.href).href], store: own.body.supplier_identifier || null };
      }
      if (!found.payoutUIList.length) return { ok: false, error: `the list stopped at ${got} of ${found.count}` };
    }
    return { ok: false, error: "the list did not end" };
  }

  /** Sends the remembered request with the changes asked for, following the order list's cursor when all of it is wanted. */
  async function repeat({ path, patch, all, waitMs }) {
    if (!Object.hasOwn(REPEATABLE, path)) return { ok: false, error: "not allowed" };
    if (site === "amazon" && path === AMAZON_DETAIL) return repeatAmazonDetail(patch && patch.id, waitMs);
    if (site === "amazon" && path === AMAZON_PAYOUTS) return repeatAmazonPayouts();
    if (site === "amazon" && path === AMAZON_EVENTS) return repeatAmazonEvents();
    if (site === "amazon" && path === AMAZON_CLAIMS) return repeatAmazonClaims();
    if (site === "meesho" && path === PAYMENTS) return repeatMeeshoPayments(patch, waitMs);
    if (site === "flipkart" && path === FK_SCREENS) return repeatFlipkartScreen(patch && patch.list, waitMs);
    // The page may still be making its first request.
    for (const end = Date.now() + (Number(waitMs) || 0); !templates[path] && Date.now() < end; ) await sleep(250);
    const own = templates[path];
    if (!own) return { ok: false, error: "the page has not made this request" };
    if (site === "amazon") return repeatAmazon(own, patch && patch.orderStatus);
    if (site === "flipkart") return repeatFlipkart(own, patch && patch.status);
    const changes = {};
    for (const key of REPEATABLE[path]) if (patch && patch[key] !== undefined) changes[key] = patch[key];
    const texts = [];
    let cursor = null;
    let got = 0;
    let total = 0; // only some responses give it; the others say 0
    for (let n = 0; n < MAX_PAGES; n++) {
      if (n) await sleep(PAUSE_MS);
      const body = { ...own.body, ...changes, ...(path === ORDERS ? { cursor } : {}) };
      const { parsed, error } = await send(path, "POST", own.headers, JSON.stringify(body));
      if (error) return { ok: false, refused: true, error };
      texts.push(JSON.stringify(redact(parsed, 0)));
      if (path !== ORDERS) break;
      const groups = parsed.data && parsed.data.groups;
      if (!Array.isArray(groups) || typeof parsed.total_count !== "number") return { ok: false, error: "the order list looks different" };
      // total_count counts order lines, and one parcel (group) can hold several, so lines are counted here too.
      got += typeof parsed.data.count === "number" ? parsed.data.count : groups.reduce((n, g) => n + ((g.orders || []).reduce((m, o) => m + ((o.sub_orders || []).length || 1), 0) || 1), 0);
      total = Math.max(total, parsed.total_count);
      if (!all || (total && got >= total)) break;
      if (!groups.length || !parsed.cursor) {
        if (got >= total) break;
        return { ok: false, error: `the list stopped at ${got} of ${total}` };
      }
      cursor = parsed.cursor;
    }
    return { ok: true, texts, store: own.body.identifier || null };
  }

  window.addEventListener("message", (ev) => {
    const d = ev.data;
    if (ev.source !== window || ev.origin !== location.origin || !d || d.__sellerDesk !== "repeat") return;
    repeat(d)
      .catch((e) => ({ ok: false, error: String((e && e.message) || e) }))
      .then((r) => window.postMessage({ ...r, __sellerDesk: "repeated", id: d.id }, location.origin));
  });

  // Flipkart's ads and previous payments screens ask through a fetch that never passes the one
  // wrapped below, so their answers are picked up where the page reads them.
  // The same is done for the campaign report on Amazon's ads site.
  const readAt = site === "flipkart" ? /^\/(fed-ads\/|napi\/graphql$)/ : location.hostname === "advertising.amazon.in" ? /\/retrieveReport$/ : null;
  if (readAt && typeof Response === "function") {
    for (const method of ["json", "text"]) {
      const read = Response.prototype[method];
      Response.prototype[method] = function (...args) {
        const result = read.apply(this, args);
        try {
          const url = this.url;
          if (url && readAt.test(new URL(url, location.href).pathname)) {
            // Attached first, so the data is copied before the page can change it.
            result
              .then((data) => handle(url, method === "text" ? data : JSON.stringify(data), { via: method, method: "POST", status: this.status, type: "application/json" }))
              .catch(() => {});
          }
        } catch {
          /* never break the page */
        }
        return result;
      };
    }
  }

  const origFetch = window.fetch;
  window.fetch = async function (...args) {
    // Flipkart's page can hand over a ready-made Request: its body must be copied before it is sent.
    let sentBody = args[1] && args[1].body;
    try {
      if (!sentBody && site === "flipkart" && args[0] && typeof args[0].clone === "function" && repeatablePath(args[0].url)) {
        sentBody = args[0].clone().text().catch(() => undefined);
      }
    } catch {
      /* never break the page */
    }
    const res = await origFetch.apply(this, args);
    try {
      const url = res.url || (args[0] && args[0].url) || String(args[0]);
      const type = res.headers.get("content-type") || "";
      const method = (args[1] && args[1].method) || (args[0] && args[0].method) || "GET";
      // Meesho's panel uses XMLHttpRequest (below); Amazon and Flipkart also use fetch.
      const path = site !== "meesho" && res.ok ? repeatablePath(url) : null;
      if (path) {
        const headers = Object.fromEntries(new Headers((args[1] && args[1].headers) || (args[0] && args[0].headers) || {}));
        remember(path, { url, method, headers, body: await sentBody });
      }
      const info = { via: "fetch", method: String(method).toUpperCase(), status: res.status, type: type.slice(0, 60) };
      if (wanted(url) && (type.includes("json") || type.includes("text"))) {
        res.clone().text().then((t) => handle(url, t, info)).catch(() => {});
      } else {
        seen(url, { ...info, size: 0 });
      }
    } catch {
      /* never break the panel */
    }
    return res;
  };

  // Flipkart puts its own fetch over the one above, and its returns and payment screens never reach it.
  // So whatever is there is wrapped again, only to remember the two list requests; the call itself is untouched.
  if (site === "flipkart") {
    let latest = window.fetch;
    const rewrap = () => {
      if (window.fetch === latest) return;
      const theirs = window.fetch;
      latest = window.fetch = function (...args) {
        try {
          const [request, init] = args;
          const url = (request && request.url) || String(request);
          if (repeatablePath(url) === FK_SCREENS) {
            const headers = Object.fromEntries(new Headers((init && init.headers) || (request && request.headers) || {}));
            const body = init && init.body !== undefined ? Promise.resolve(init.body) : request && typeof request.clone === "function" ? request.clone().text() : Promise.resolve(null);
            body.then((b) => typeof b === "string" && remember(FK_SCREENS, { headers, body: b })).catch(() => {});
          }
        } catch {
          /* never break the page */
        }
        return theirs.apply(this, args);
      };
    };
    // Often while the page starts, then now and then: screens loaded later may replace it again.
    const early = setInterval(rewrap, 50);
    setTimeout(() => { clearInterval(early); setInterval(rewrap, 1000); }, 20_000);
  }

  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__sdUrl = url;
    this.__sdMethod = method;
    this.__sdHeaders = {};
    return origOpen.call(this, method, url, ...rest);
  };
  const origHeader = XMLHttpRequest.prototype.setRequestHeader;
  XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
    if (this.__sdHeaders) this.__sdHeaders[name] = value;
    return origHeader.call(this, name, value);
  };
  XMLHttpRequest.prototype.send = function (...args) {
    try {
      const path = repeatablePath(this.__sdUrl);
      if (path) {
        const request = { url: this.__sdUrl, method: this.__sdMethod, headers: this.__sdHeaders, body: args[0] };
        this.addEventListener("load", () => this.status === 200 && remember(path, request));
      }
      this.addEventListener("load", () => {
        try {
          const url = this.responseURL || this.__sdUrl;
          const info = {
            via: "xhr:" + (this.responseType || "text"),
            method: String(this.__sdMethod || "GET").toUpperCase(),
            status: this.status,
            type: (this.getResponseHeader("content-type") || "").slice(0, 60),
          };
          if (!wanted(url)) seen(url, { ...info, size: 0 });
          else if (this.responseType === "" || this.responseType === "text") handle(url, this.responseText, info);
          else if (this.responseType === "json" && this.response) handle(url, JSON.stringify(this.response), info);
          else if (this.responseType === "blob" && this.response && /json|text/.test(info.type)) {
            this.response.text().then((t) => handle(url, t, info)).catch(() => {});
          } else seen(url, { ...info, size: 0 });
        } catch {
          /* ignore */
        }
      });
    } catch {
      /* ignore */
    }
    return origSend.apply(this, args);
  };
})();
