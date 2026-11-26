const $ = (id) => document.getElementById(id);

function when(iso) {
  if (!iso) return "never";
  return new Date(iso).toLocaleString(undefined, { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
}

function describeLast(last) {
  const p = $("last");
  p.replaceChildren();
  if (!last) {
    p.textContent = "Not run yet.";
    return;
  }
  const pill = document.createElement("span");
  pill.className = "pill " + (last.ok ? "ok" : "bad");
  pill.textContent = last.ok ? "OK" : "Failed";
  p.append(pill, ` ${when(last.at)} (${last.trigger})`);
  const detail = document.createElement("div");
  if (last.ok) {
    const s = last.sheet || {};
    const sent = last.sent || {};
    detail.textContent =
      `${last.pages.length} pages read, ${sent.ordersSeen || 0} order lines received. ` +
      (s.skipped ? s.skipped : `Sheet: ${s.cellsUpdated || 0} cells updated, ${s.rowsAppended || 0} new rows.`);
  } else {
    detail.textContent = last.error;
  }
  p.append(detail);
}

async function refresh() {
  const r = await chrome.runtime.sendMessage({ type: "status" });
  $("unpaired").hidden = r.paired;
  $("paired").hidden = !r.paired;
  if (!r.paired) return;
  const c = r.state.config || {};
  $("firm").textContent = c.firm || r.state.firm || "—";
  $("tab").textContent = c.sheetTab || "—";
  $("store").textContent = c.storeId || r.state.storeId || "open the Meesho panel once";
  $("auto").textContent = c.autoSyncMinutes ? `every ${c.autoSyncMinutes} min` : "off";
  describeLast(r.state.lastSync);
  if (r.server) {
    const counts = Object.entries(r.server.statusCounts || {})
      .map(([k, v]) => `${k} ${v}`)
      .join(" · ");
    $("counts").textContent = (counts || "No orders yet.") + ` · waiting for sheet: ${r.server.waitingForSheet}`;
    $("counts-box").hidden = false;
  }
  $("error").hidden = !r.error;
  $("error").textContent = r.error || "";
  $("sync").disabled = r.running;
  $("sync").textContent = r.running ? "Syncing…" : "Sync now";
}

$("sync").addEventListener("click", async () => {
  $("sync").disabled = true;
  $("sync").textContent = "Syncing…";
  await chrome.runtime.sendMessage({ type: "syncNow" });
  await refresh();
});
$("pair").addEventListener("click", () => chrome.runtime.openOptionsPage());

refresh();
