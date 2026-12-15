import { columnLetter, quoteTab, type CellUpdate, type CellValue } from "./sheet-plan.js";

/** Google Sheets access with a service account (the sheet is shared with its email). */

interface ServiceAccount {
  client_email: string;
  private_key: string;
}

let cached: { token: string; expires: number; email: string } | null = null;

function b64url(data: ArrayBuffer | string): string {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * Turns the key file's private_key into DER bytes. Accepts the key as Google
 * writes it, and also with its line breaks left as the two characters "\n"
 * (which happens when the JSON was escaped twice on the way in).
 */
export function privateKeyDer(pem: string): ArrayBuffer {
  const text = pem.replace(/\\r/g, "").replace(/\\n/g, "\n").trim();
  if (/BEGIN RSA PRIVATE KEY/.test(text)) {
    throw new Error(
      "This private key is in the old RSA format. Download a new JSON key for the service account in Google Cloud and use that file.",
    );
  }
  if (!/BEGIN PRIVATE KEY/.test(text) || !/END PRIVATE KEY/.test(text)) {
    throw new Error(
      "The private_key in GOOGLE_SERVICE_ACCOUNT_JSON is incomplete (it should run from -----BEGIN PRIVATE KEY----- to -----END PRIVATE KEY-----). Use the whole JSON key file from Google Cloud.",
    );
  }
  const body = text.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  let bin: string;
  try {
    bin = atob(body);
  } catch {
    throw new Error("The private_key in GOOGLE_SERVICE_ACCOUNT_JSON has been changed or cut. Use the whole JSON key file from Google Cloud.");
  }
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

export function parseServiceAccount(json: string): ServiceAccount {
  let sa: Partial<ServiceAccount>;
  const text = (json ?? "").trim();
  if (!text) throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON is not set. Add the service account key file as that secret.");
  try {
    // Also accept the value wrapped in quotes, as some editors save it.
    const unwrapped = /^'.*'$/s.test(text) ? text.slice(1, -1) : text;
    const parsed = JSON.parse(unwrapped) as unknown;
    sa = (typeof parsed === "string" ? JSON.parse(parsed) : parsed) as Partial<ServiceAccount>;
  } catch {
    throw new Error(
      "GOOGLE_SERVICE_ACCOUNT_JSON is not valid JSON. Use the whole key file; in .dev.vars it must be on one line.",
    );
  }
  if (!sa.client_email || !sa.private_key) {
    throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON is missing client_email or private_key.");
  }
  return { client_email: sa.client_email, private_key: sa.private_key };
}

export async function getAccessToken(saJson: string): Promise<string> {
  const sa = parseServiceAccount(saJson);
  const now = Math.floor(Date.now() / 1000);
  if (cached && cached.email === sa.client_email && cached.expires - 60 > now) return cached.token;

  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64url(
    JSON.stringify({
      iss: sa.client_email,
      scope: "https://www.googleapis.com/auth/spreadsheets",
      aud: "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 3600,
    }),
  );
  const der = privateKeyDer(sa.private_key);
  let key: CryptoKey;
  try {
    key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, [
      "sign",
    ]);
  } catch {
    throw new Error("The private_key in GOOGLE_SERVICE_ACCOUNT_JSON can't be read. Use the whole JSON key file from Google Cloud.");
  }
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${header}.${claims}`));
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${header}.${claims}.${b64url(sig)}`,
    }),
  });
  const data = (await res.json()) as { access_token?: string; expires_in?: number; error_description?: string };
  if (!res.ok || !data.access_token) {
    throw new Error(`Google sign-in failed: ${data.error_description ?? res.status}`);
  }
  cached = { token: data.access_token, expires: now + (data.expires_in ?? 3600), email: sa.client_email };
  return data.access_token;
}

const API = "https://sheets.googleapis.com/v4/spreadsheets";

async function call<T>(token: string, url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  if (!res.ok) {
    const text = await res.text();
    let message = text.slice(0, 300);
    try {
      message = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? message;
    } catch {
      /* keep text */
    }
    if (res.status === 403) {
      message += " — share the sheet with the service account email as an Editor.";
    }
    throw new Error(`Google Sheets ${res.status}: ${message}`);
  }
  return (await res.json()) as T;
}

export async function readTab(token: string, sheetId: string, tab: string): Promise<string[][]> {
  const range = encodeURIComponent(`${quoteTab(tab)}!A1:Z`);
  const data = await call<{ values?: string[][] }>(
    token,
    `${API}/${sheetId}/values/${range}?valueRenderOption=FORMATTED_VALUE`,
  );
  return data.values ?? [];
}

export async function writeCells(token: string, sheetId: string, tab: string, updates: CellUpdate[]): Promise<void> {
  for (let i = 0; i < updates.length; i += 500) {
    const data = updates.slice(i, i + 500).map((u) => ({
      range: `${quoteTab(tab)}!${columnLetter(u.col)}${u.row}`,
      values: [[u.value]],
    }));
    await call(token, `${API}/${sheetId}/values:batchUpdate`, {
      method: "POST",
      body: JSON.stringify({ valueInputOption: "USER_ENTERED", data }),
    });
  }
}

export async function appendRows(token: string, sheetId: string, tab: string, rows: CellValue[][]): Promise<void> {
  if (rows.length === 0) return;
  const range = encodeURIComponent(`${quoteTab(tab)}!A1`);
  await call(
    token,
    `${API}/${sheetId}/values/${range}:append?valueInputOption=USER_ENTERED&insertDataOption=OVERWRITE`,
    { method: "POST", body: JSON.stringify({ values: rows }) },
  );
}

export async function listTabs(token: string, sheetId: string): Promise<{ sheetId: number; title: string }[]> {
  const data = await call<{ sheets?: { properties: { sheetId: number; title: string } }[] }>(
    token,
    `${API}/${sheetId}?fields=sheets.properties(sheetId,title)`,
  );
  return (data.sheets ?? []).map((s) => s.properties);
}

const batchUpdate = (token: string, sheetId: string, requests: unknown[]) =>
  call(token, `${API}/${sheetId}:batchUpdate`, { method: "POST", body: JSON.stringify({ requests }) });

/** Adds a tab with a bold, frozen header row, in one step. */
export async function addTab(token: string, sheetId: string, title: string, headers: string[]): Promise<void> {
  const id = crypto.getRandomValues(new Uint32Array(1))[0]! >>> 1;
  await batchUpdate(token, sheetId, [
    { addSheet: { properties: { sheetId: id, title, gridProperties: { rowCount: 1000, columnCount: headers.length, frozenRowCount: 1 } } } },
    {
      updateCells: {
        start: { sheetId: id, rowIndex: 0, columnIndex: 0 },
        rows: [{ values: headers.map((h) => ({ userEnteredValue: { stringValue: h }, userEnteredFormat: { textFormat: { bold: true } } })) }],
        fields: "userEnteredValue,userEnteredFormat.textFormat.bold",
      },
    },
  ]);
}

/** Copies a tab from one spreadsheet into another under the given name. */
export async function copyTab(token: string, fromSheet: string, tabId: number, toSheet: string, title: string, index?: number): Promise<void> {
  const copied = await call<{ sheetId: number }>(token, `${API}/${fromSheet}/sheets/${tabId}:copyTo`, {
    method: "POST",
    body: JSON.stringify({ destinationSpreadsheetId: toSheet }),
  });
  const at = index === undefined ? {} : { index };
  await batchUpdate(token, toSheet, [
    { updateSheetProperties: { properties: { sheetId: copied.sheetId, title, ...at }, fields: ["title", ...Object.keys(at)].join(",") } },
  ]);
}
