// Runs inside the Meesho panel page (main world). Copies the JSON the panel
// loads for itself and hands it to bridge.js. It never sends requests of its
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

  function isMeesho(url) {
    try {
      const h = new URL(url, location.href).hostname;
      return h === "meesho.com" || h.endsWith(".meesho.com");
    } catch {
      return false;
    }
  }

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
      if (PII.test(k)) continue;
      out[k] = redact(v, depth + 1);
    }
    return out;
  }

  function handle(apiUrl, text) {
    if (typeof text !== "string" || text.length < 20 || text.length > MAX_CHARS) return;
    const first = text.trimStart()[0];
    if (first !== "{" && first !== "[") return;
    if (!RELEVANT.test(text)) return;
    const parsed = parseSafe(text);
    if (parsed === undefined) return;
    window.postMessage(
      { __sellerDesk: "capture", apiUrl: String(apiUrl).slice(0, 500), text: JSON.stringify(redact(parsed, 0)) },
      location.origin,
    );
  }

  const origFetch = window.fetch;
  window.fetch = async function (...args) {
    const res = await origFetch.apply(this, args);
    try {
      const url = res.url || (args[0] && args[0].url) || String(args[0]);
      const type = res.headers.get("content-type") || "";
      if (isMeesho(url) && (type.includes("json") || type.includes("text"))) {
        res.clone().text().then((t) => handle(url, t)).catch(() => {});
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
    return origOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function (...args) {
    try {
      this.addEventListener("load", () => {
        try {
          const url = this.responseURL || this.__sdUrl;
          if (!isMeesho(url)) return;
          if (this.responseType === "" || this.responseType === "text") handle(url, this.responseText);
          else if (this.responseType === "json" && this.response) handle(url, JSON.stringify(this.response));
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
