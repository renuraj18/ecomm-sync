#!/usr/bin/env node
// Restores the order-tracker dashboard into a Google Sheet from the template.
//
//   node sheets/restore-dashboard.mjs <sheet link or id>            restore
//   node sheets/restore-dashboard.mjs <sheet link or id> --dry-run  show what would change
//
// Options:
//   --template <link or id>  template sheet (default: the Ecomm Sync template below)
//   --key <file>             service account key file (default: GOOGLE_SERVICE_ACCOUNT_JSON in server/.dev.vars)
//
// What it does, in order, so every formula links up:
//   1. Firm tabs the target doesn't have are copied from the template (headers only).
//   2. Combined Orders, Dashboard Helper and Dashboard: an existing tab is kept,
//      renamed "<name> (old <date time>)"; then the template's tab is copied in.
//   3. Dashboard is moved to the first position.
// Nothing is deleted. The service account must be an Editor of the target sheet
// and a Viewer of the template.

import { createSign } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_TEMPLATE = "1ZKncSU_FuhUMVHsUrYnpyvWBGt8Yqd03jcVDPaW-Lac";
const DASHBOARD_TABS = ["Combined Orders", "Dashboard Helper", "Dashboard"]; // copy order matters
const API = "https://sheets.googleapis.com/v4/spreadsheets";
const HERE = dirname(fileURLToPath(import.meta.url));

function fail(msg) {
  console.error(`Error: ${msg}`);
  process.exit(1);
}

function sheetIdFrom(input) {
  const m = String(input || "").match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,})/);
  if (m) return m[1];
  if (/^[a-zA-Z0-9_-]{20,}$/.test(input || "")) return input;
  return null;
}

function parseArgs(argv) {
  const out = { dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run") out.dryRun = true;
    else if (a === "--template") out.template = argv[++i];
    else if (a === "--key") out.key = argv[++i];
    else if (a === "-h" || a === "--help") out.help = true;
    else if (!out.target) out.target = a;
    else fail(`Unknown argument: ${a}`);
  }
  return out;
}

function loadServiceAccount(keyPath) {
  let json;
  if (keyPath) {
    json = readFileSync(keyPath, "utf8");
  } else {
    const devVars = join(HERE, "..", "server", ".dev.vars");
    if (!existsSync(devVars)) fail("No --key given and server/.dev.vars not found.");
    const line = readFileSync(devVars, "utf8")
      .split(/\r?\n/)
      .find((l) => l.startsWith("GOOGLE_SERVICE_ACCOUNT_JSON="));
    if (!line) fail("GOOGLE_SERVICE_ACCOUNT_JSON is not in server/.dev.vars. Pass --key <file>.");
    json = line.slice("GOOGLE_SERVICE_ACCOUNT_JSON=".length);
  }
  let sa;
  try {
    sa = JSON.parse(json);
  } catch {
    fail("The service account key isn't valid JSON.");
  }
  if (!sa.client_email || !sa.private_key) fail("The key has no client_email or private_key.");
  return sa;
}

async function accessToken(sa) {
  const b64 = (o) => Buffer.from(typeof o === "string" ? o : JSON.stringify(o)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64({ alg: "RS256", typ: "JWT" })}.${b64({
    iss: sa.client_email,
    scope: "https://www.googleapis.com/auth/spreadsheets",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  })}`;
  const sig = createSign("RSA-SHA256").update(unsigned).sign(sa.private_key.replace(/\\n/g, "\n")).toString("base64url");
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${unsigned}.${sig}` }),
  });
  const data = await res.json();
  if (!data.access_token) fail(`Google sign-in failed: ${data.error_description || res.status}`);
  return data.access_token;
}

async function call(token, url, init = {}) {
  const res = await fetch(url, {
    ...init,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data.error?.message || res.status;
    const hint = res.status === 403 || res.status === 404 ? " (is the sheet shared with the service account?)" : "";
    throw new Error(`${msg}${hint}`);
  }
  return data;
}

const tabsOf = async (token, id) =>
  (await call(token, `${API}/${id}?fields=properties.title,sheets.properties(sheetId,title,index)`)).sheets.map(
    (s) => s.properties,
  );

const stamp = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}${p(d.getMinutes())}`;
};

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.target) {
    console.log("Usage: node sheets/restore-dashboard.mjs <sheet link or id> [--dry-run] [--template <id>] [--key <file>]");
    process.exit(args.help ? 0 : 2);
  }
  const target = sheetIdFrom(args.target) || fail("That doesn't look like a Google Sheet link or id.");
  const template = sheetIdFrom(args.template || DEFAULT_TEMPLATE) || fail("Bad --template.");
  if (target === template) fail("The target is the template itself.");

  const sa = loadServiceAccount(args.key);
  const token = await accessToken(sa);
  console.log(`Signed in as ${sa.client_email}`);

  const tplTabs = await tabsOf(token, template);
  let tgtTabs = await tabsOf(token, target);
  const has = (name) => tgtTabs.some((t) => t.title === name);
  const firmTabs = tplTabs.filter((t) => !DASHBOARD_TABS.includes(t.title));
  const plan = [];
  for (const t of firmTabs) if (!has(t.title)) plan.push(`add firm tab "${t.title}" (headers only)`);
  for (const name of DASHBOARD_TABS) {
    if (!tplTabs.some((t) => t.title === name)) fail(`The template has no "${name}" tab.`);
    if (has(name)) plan.push(`keep current "${name}" as "${name} (old …)"`);
    plan.push(`copy "${name}" from the template`);
  }
  plan.push(`move "Dashboard" to the first tab`);

  console.log(`\nTarget: https://docs.google.com/spreadsheets/d/${target}/edit`);
  for (const step of plan) console.log(`  - ${step}`);
  if (args.dryRun) {
    console.log("\nDry run: nothing changed.");
    return;
  }

  const rename = (sheetId, title, extra = {}) =>
    call(token, `${API}/${target}:batchUpdate`, {
      method: "POST",
      body: JSON.stringify({
        requests: [
          {
            updateSheetProperties: {
              properties: { sheetId, title, ...extra },
              fields: ["title", ...Object.keys(extra)].join(","),
            },
          },
        ],
      }),
    });
  const copyIn = async (tab) => {
    const copied = await call(token, `${API}/${template}/sheets/${tab.sheetId}:copyTo`, {
      method: "POST",
      body: JSON.stringify({ destinationSpreadsheetId: target }),
    });
    return copied.sheetId;
  };

  // 1. Firm tabs first: the other tabs' formulas refer to them by name.
  for (const t of firmTabs) {
    if (has(t.title)) continue;
    await rename(await copyIn(t), t.title);
    console.log(`Added "${t.title}"`);
  }

  // 2. Dashboard tabs, in order, keeping any current ones as backups.
  const when = stamp();
  tgtTabs = await tabsOf(token, target);
  for (const name of DASHBOARD_TABS) {
    const current = tgtTabs.find((t) => t.title === name);
    if (current) {
      await rename(current.sheetId, `${name} (old ${when})`);
      console.log(`Kept the current "${name}" as "${name} (old ${when})"`);
    }
    const tpl = tplTabs.find((t) => t.title === name);
    const newId = await copyIn(tpl);
    await rename(newId, name, name === "Dashboard" ? { index: 0 } : {});
    console.log(`Copied "${name}" from the template`);
  }

  console.log(`\nDone: https://docs.google.com/spreadsheets/d/${target}/edit`);
  console.log('When the new dashboard looks right, you can delete the "(old …)" tabs.');
}

main().catch((e) => fail(e.message));
