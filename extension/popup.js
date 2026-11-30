const $ = (id) => document.getElementById(id);

let running = false;
let progress = null;
let tick = null;

function when(iso) {
  if (!iso) return "never";
  return new Date(iso).toLocaleString(undefined, { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
}

function elapsed(fromMs) {
  const s = Math.max(0, Math.round((Date.now() - fromMs) / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

function describeLast(last) {
  const p = $("last");
  p.replaceChildren();
  if (!last) {
    p.textContent = "Not run yet.";
    return;
  }
  const pill = document.createElement("span");
  pill.className = "pill " + (last.ok ? "ok" : last.stopped ? "warn" : "bad");
  pill.textContent = last.ok ? "OK" : last.stopped ? "Stopped" : "Failed";
  const modeText = last.mode === "full" ? "full sync" : "recent orders";
  p.append(pill, ` ${when(last.at)} · ${modeText} (${last.trigger === "schedule" ? "automatic" : last.trigger === "admin" ? "from admin" : "manual"})`);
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

function renderProgress() {
  const show = running && progress && progress.running;
  $("progress-box").hidden = !show;
  $("sync-buttons").hidden = Boolean(show);
  $("stop").hidden = !show;
  if (!show) {
    clearInterval(tick);
    tick = null;
    return;
  }
  $("p-title").textContent = progress.mode === "full" ? "Full sync" : "Syncing recent orders";
  const total = progress.total || 0;
  const step = progress.step || 0;
  const pct = total ? Math.round(((step - 0.5) / total) * 100) : 5;
  $("p-bar").style.width = `${Math.max(3, Math.min(100, pct))}%`;
  $("p-bar-wrap").setAttribute("aria-valuemax", String(total || 1));
  $("p-bar-wrap").setAttribute("aria-valuenow", String(step));
  $("p-page").textContent = total ? `Page ${step} of ${total}: ${progress.page}` : "Getting ready";
  $("p-phase").textContent = progress.phase || "";
  $("p-orders").textContent = `Order lines received so far: ${progress.ordersSeen || 0}`;
  $("p-elapsed").textContent = progress.startedAt ? elapsed(progress.startedAt) : "";
  if (!tick) tick = setInterval(() => progress && ($("p-elapsed").textContent = elapsed(progress.startedAt)), 1000);
}

function showVersions(config) {
  const mine = chrome.runtime.getManifest().version;
  const latest = config && config.latestExtensionVersion;
  $("versions").textContent =
    `Extension ${mine}` +
    (latest && latest !== mine ? ` (server expects ${latest})` : "") +
    (config ? ` · Server ${config.serverVersion || "unknown"}` : "");
}

async function refresh() {
  const r = await chrome.runtime.sendMessage({ type: "status" });
  $("unpaired").hidden = r.paired;
  $("paired").hidden = !r.paired;
  showVersions(r.paired ? r.state.config : null);
  if (!r.paired) return;
  const c = r.state.config || {};
  $("firm").textContent = c.firm || r.state.firm || "—";
  $("tab").textContent = c.sheetTab || "—";
  $("store").textContent = c.storeId || r.state.storeId || "found on first sync";
  $("auto").textContent = c.autoSyncMinutes
    ? `recent orders every ${c.autoSyncMinutes} min` +
      (c.fullSyncEveryHours ? `, full sync every ${c.fullSyncEveryHours} h` : "")
    : "off";
  $("full-note").textContent = r.state.lastFullAt ? `Last full sync: ${when(r.state.lastFullAt)}` : "No full sync yet.";
  running = r.running;
  progress = (await chrome.storage.local.get("progress")).progress || null;
  renderProgress();
  describeLast(r.state.lastSync);
  if (r.server) {
    const counts = Object.entries(r.server.statusCounts || {})
      .map(([k, v]) => `${k} ${v}`)
      .join(" · ");
    $("counts").textContent = (counts || "No orders yet.") + ` · waiting for sheet: ${r.server.waitingForSheet}`;
    $("counts-box").hidden = false;
  }
  const err = r.error || r.state.authError || "";
  $("error").hidden = !err;
  $("error").textContent = err;
  $("repair").hidden = !r.state.authError;
}

// Live updates while the popup is open.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes.progress) {
    progress = changes.progress.newValue || null;
    running = Boolean(progress && progress.running);
    renderProgress();
    if (!running) refresh(); // finished or stopped: show the result
  }
  if (changes.lastSync) describeLast(changes.lastSync.newValue);
});

async function startSync(mode) {
  $("sync").disabled = true;
  $("sync-full").disabled = true;
  await chrome.runtime.sendMessage({ type: "syncNow", mode });
  $("sync").disabled = false;
  $("sync-full").disabled = false;
  running = true;
  await refresh();
}
$("sync").addEventListener("click", () => startSync("recent"));
$("sync-full").addEventListener("click", () => startSync("full"));

$("stop").addEventListener("click", async () => {
  $("stop").disabled = true;
  $("stop").textContent = "Stopping…";
  if (progress) $("p-phase").textContent = "Stopping after the current step…";
  await chrome.runtime.sendMessage({ type: "stop" });
  setTimeout(() => {
    $("stop").disabled = false;
    $("stop").textContent = "Stop";
  }, 1500);
});

$("pair").addEventListener("click", () => chrome.runtime.openOptionsPage());

refresh();
