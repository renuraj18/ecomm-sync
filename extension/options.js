const $ = (id) => document.getElementById(id);

function showError(msg) {
  $("error").hidden = !msg;
  $("error").textContent = msg || "";
}

function originOf(input) {
  let url;
  try {
    url = new URL(input.trim());
  } catch {
    throw new Error("Enter the full server address, starting with https://");
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !local) throw new Error("The server address must start with https://");
  return url.origin;
}

async function render() {
  const st = await chrome.storage.local.get(["server", "key", "firm", "device", "config"]);
  const paired = Boolean(st.key);
  const config = paired ? st.config : null;
  $("versions").textContent =
    `Extension ${chrome.runtime.getManifest().version}` + (config ? ` · Server ${config.serverVersion || "unknown"}` : "");
  $("paired-box").hidden = !paired;
  $("pair-title").textContent = paired ? "Pair again" : "Pair this browser";
  if (st.server) $("server").value = st.server;
  if (paired) {
    $("p-server").textContent = st.server;
    $("p-firm").textContent = st.firm || "—";
    $("p-device").textContent = st.device || "—";
    $("admin-link").href = st.server + "/admin";
  }
}

$("pair-form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  showError("");
  $("pair-btn").disabled = true;
  try {
    const origin = originOf($("server").value);
    // Chrome asks once for permission to talk to this server.
    const granted = await chrome.permissions.request({ origins: [origin + "/*"] });
    if (!granted) throw new Error("Chrome needs permission to reach the server. Click Pair again and allow it.");
    const res = await fetch(origin + "/api/pair", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: $("code").value }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `The server answered ${res.status}.`);
    await chrome.storage.local.set({
      server: origin,
      key: data.key,
      firm: data.firm,
      device: data.device,
      config: null,
      lastSync: null,
    });
    await chrome.storage.local.remove("authError");
    const r = await chrome.runtime.sendMessage({ type: "paired" });
    if (r && r.ok === false) throw new Error(r.error);
    $("code").value = "";
    await render();
  } catch (e) {
    showError(e.message);
  } finally {
    $("pair-btn").disabled = false;
  }
});

$("unpair").addEventListener("click", async () => {
  await chrome.storage.local.remove(["key", "firm", "device", "config", "lastSync"]);
  await chrome.alarms.clearAll();
  await render();
});

render();
