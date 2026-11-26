// Runs in the extension's own world on Meesho panel pages. Passes captured
// panel data to the background worker, reports the page address (for the
// store id), and scrolls tables during a sync so every row loads.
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
  reportPage();
  setInterval(reportPage, 2000);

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
    while (Date.now() < end) {
      const els = scrollables();
      for (const el of els) el.scrollTop = el.scrollTop + Math.max(el.clientHeight * 0.8, 300);
      await sleep(700);
      const heights = els.map((e) => `${e.scrollTop}/${e.scrollHeight}`).join(",");
      if (heights === lastHeights) break; // nothing more to load
      lastHeights = heights;
    }
    for (const el of scrollables()) el.scrollTop = 0;
  }

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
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
