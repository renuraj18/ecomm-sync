// Runs in the extension's own world on Meesho, Flipkart and Amazon seller pages. Passes captured
// panel data to the background worker, reports the page address (for the
// store id), passes on requests to repeat one of the page's reads, and scrolls tables during a sync so every row loads.
(() => {
  function send(msg) {
    try {
      chrome.runtime.sendMessage(msg).catch(() => {});
    } catch {
      /* extension reloaded; ignore */
    }
  }

  window.addEventListener("message", (ev) => {
    if (ev.source !== window || ev.origin !== location.origin) return;
    const d = ev.data;
    if (!d) return;
    if (d.__sellerDesk === "capture" && typeof d.text === "string") {
      send({ type: "capture", pageUrl: location.href, apiUrl: d.apiUrl, text: d.text });
    } else if (d.__sellerDesk === "seen" && typeof d.path === "string") {
      send({
        type: "seen",
        pageUrl: location.href,
        call: { host: d.host, path: d.path, method: d.method, status: d.status, via: d.via, type: d.type, size: d.size, json: d.json, relevant: d.relevant },
      });
    }
  });

  let lastUrl = "";
  function reportPage() {
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      send({ type: "page", url: location.href });
    }
  }
  // The store id is only read from Meesho addresses, and only while the tab is in view.
  if (location.hostname === "supplier.meesho.com") {
    reportPage();
    setInterval(() => document.hidden || reportPage(), 5000);
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function scrollables() {
    const found = [];
    for (const el of document.querySelectorAll("div, main, section, tbody, ul")) {
      if (el.scrollHeight > el.clientHeight + 80 && el.clientHeight > 150) {
        const oy = getComputedStyle(el).overflowY;
        if (oy === "auto" || oy === "scroll") found.push(el);
      }
    }
    found.push(document.scrollingElement || document.documentElement);
    return found;
  }

  // Scrolls every scrollable area down in steps, then back up. Scrolling only: no clicks.
  async function scrollAll(seconds) {
    const end = Date.now() + seconds * 1000;
    let lastHeights = "";
    let els = [];
    // Finding the scrollable areas looks at every element, so it is not repeated on each step.
    for (let step = 0; Date.now() < end; step++) {
      if (step % 4 === 0) els = scrollables();
      for (const el of els) el.scrollTop = el.scrollTop + Math.max(el.clientHeight * 0.8, 300);
      await sleep(700);
      const heights = els.map((e) => `${e.scrollTop}/${e.scrollHeight}`).join(",");
      if (heights === lastHeights) {
        if (step % 4 === 0) break; // nothing more to load
        step = -1; // look again for new areas before stopping
        continue;
      }
      lastHeights = heights;
    }
    for (const el of scrollables()) el.scrollTop = 0;
  }

  // Flipkart views the extension may open. Exact text only: nothing else is ever clicked.
  const VIEW_CONTROLS = new Set(["To Accept", "To Pack", "To Dispatch", "In Transit", "Pending Service", "Completed Orders", "Order ID",
    "Awaiting your Response", "Processing", "Approved", "Closed for No Response", "Not Approved"]);

  function clickView(label) {
    if (location.hostname !== "seller.flipkart.com" || !(VIEW_CONTROLS.has(label) || label === "All")) return false;
    // The list filter reads "All (2)": the count is required, so no other "All" matches.
    const matches = label === "All" ? (text) => /^All \(\d+\)$/.test(text) : (text) => text === label;
    // The first visible element whose own text is exactly the label (tabs sit above any table).
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!matches(node.textContent.trim())) continue;
      const el = node.parentElement;
      if (!el || !el.getClientRects().length || el.closest("a[href^='http'], input, select")) continue;
      el.click();
      return true;
    }
    return false;
  }

  // Asks hook.js to repeat one of the page's own reads and waits for its answer.
  function askHook(msg) {
    return new Promise((resolve) => {
      const id = crypto.randomUUID();
      const listen = (ev) => {
        if (ev.source !== window || ev.origin !== location.origin) return;
        const d = ev.data;
        if (!d || d.__sellerDesk !== "repeated" || d.id !== id) return;
        window.removeEventListener("message", listen);
        resolve({ ok: d.ok, refused: d.refused, error: d.error, texts: d.texts, urls: d.urls, store: d.store });
      };
      window.addEventListener("message", listen);
      window.postMessage({ __sellerDesk: "repeat", id, path: msg.path, patch: msg.patch, all: msg.all, waitMs: msg.waitMs }, location.origin);
    });
  }

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg && msg.type === "repeat") {
      askHook(msg).then(reply);
      return true;
    }
    if (msg && msg.type === "view") {
      reply({ clicked: clickView(msg.label) });
      return false;
    }
    if (msg && msg.type === "shows") {
      reply({ found: document.body.innerText.toLowerCase().includes(String(msg.text).toLowerCase()) });
      return false;
    }
    if (msg && msg.type === "scroll") {
      scrollAll(Number(msg.seconds) || 8).then(() => reply({ ok: true }));
      return true;
    }
    if (msg && msg.type === "where") {
      reply({ url: location.href, title: document.title });
    }
    return false;
  });
})();
