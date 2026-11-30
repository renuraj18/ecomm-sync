// Runs inside the Meesho, Flipkart and Amazon seller pages (main world).
// Copies the JSON the page loads for itself and hands it to bridge.js. It never sends requests of its
// own and never clicks anything. Customer details are removed before the data
// leaves the page.
(() => {
  if (window.__sellerDeskHook) return;
  window.__sellerDeskHook = true;

  const MAX_CHARS = 1_400_000;
  // Only responses that look like orders, returns, claims or inventory.
  const RELEVANT = /sub_?order|suborder|awb|return|claim|ticket|sku|meesho_price|supplier_price/i;
  // Keys whose values (and everything under them) are dropped.
  const PII = /customer|buyer|recipient|consignee|receiver|address|phone|mobile|email|pincode|pin_code|zipcode|landmark|gstin|contact|bank|ifsc|(^|_)upi|(^|_)pan(_?no|_?number)?$|aadhaar|(^|_)otp($|_)|token|password|session|cookie/i;

  const site = location.hostname === "seller.flipkart.com" ? "flipkart" : location.hostname === "sellercentral.amazon.in" ? "amazon" : "meesho";
  // Flipkart and Amazon name buyers in more ways: drop these too, on those sites only.
  const NAME_PII = /first_?name|last_?name|full_?name|user_?name|^name_?on|^city$|consumer|shipping_?to|ship_?to/i;
  const OTHER_RELEVANT = /order_?id|order_?item|shipment|asin|claim|return/i;
  // Calls on those sites that never hold orders.
  const NOISE = /\/trim\/|\/mons\/|weblab|\/homepage\/|account-switcher|\/i18n\/|\/prefs\/|manifest-v3|batch-events|getQuestionnaire|riddler|get-locations|snoopy|metrics|telemetry|\/events?\b|\/track\b|\/log(ging)?\b/i;

  /** Decided from the address alone, before a response is read. */
  function wanted(url) {
    try {
      const u = new URL(url, location.href);
      if (/\.(js|css|html?|png|jpe?g|gif|svg|webp|woff2?|ico|map)$/i.test(u.pathname) && site !== "amazon") return false;
      if (site === "flipkart") return u.hostname === location.hostname && /^\/(napi|orchestrator)\//.test(u.pathname) && !NOISE.test(u.pathname);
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

  const origFetch = window.fetch;
  window.fetch = async function (...args) {
    const res = await origFetch.apply(this, args);
    try {
      const url = res.url || (args[0] && args[0].url) || String(args[0]);
      const type = res.headers.get("content-type") || "";
      const method = (args[1] && args[1].method) || (args[0] && args[0].method) || "GET";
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

  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__sdUrl = url;
    this.__sdMethod = method;
    return origOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function (...args) {
    try {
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
