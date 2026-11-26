import { getFirm, getSheetId, getSheetWrites, listFirms } from "./config.js";
import { dirtyOrders, markSynced, releaseLock, takeLock } from "./db.js";
import { formatSheetDate } from "./dates.js";
import { appendRows, getAccessToken, readTab, writeCells } from "./google.js";
import { COLUMNS, buildSheetPlan } from "./sheet-plan.js";
import type { Env } from "./types.js";

export interface SyncResult {
  firm: string;
  ordersPending: number;
  cellsUpdated: number;
  rowsAppended: number;
  skipped?: string;
  missingColumns?: string[];
}

async function sheetIdOrThrow(env: Env): Promise<string> {
  const id = await getSheetId(env.DB);
  if (!id) throw new Error("No Google Sheet is set. Add it on the admin page.");
  return id;
}

/** Writes a firm's changed orders to its sync tab. */
export async function syncFirm(env: Env, firmName: string, trigger = "manual"): Promise<SyncResult> {
  const firm = await getFirm(env.DB, firmName);
  if (!firm) throw new Error(`Firm "${firmName}" is not set up on the admin page.`);
  if (!firm.active) return { firm: firm.name, ordersPending: 0, cellsUpdated: 0, rowsAppended: 0, skipped: "Firm is paused." };

  if (!(await getSheetWrites(env.DB))) {
    return {
      firm: firm.name,
      ordersPending: 0,
      cellsUpdated: 0,
      rowsAppended: 0,
      skipped: "Writing to the sheet is off. Check the orders on the admin page, then turn it on.",
    };
  }

  const lock = `sheet:${firm.name}`;
  if (!(await takeLock(env.DB, lock, 120))) {
    return { firm: firm.name, ordersPending: 0, cellsUpdated: 0, rowsAppended: 0, skipped: "Another sync is running." };
  }
  const run = await env.DB.prepare("INSERT INTO sync_runs (firm, trigger, started_at) VALUES (?, ?, ?) RETURNING id")
    .bind(firm.name, trigger, new Date().toISOString())
    .first<{ id: number }>();
  try {
    const orders = await dirtyOrders(env.DB, firm.name);
    if (orders.length === 0) {
      await finishRun(env, run?.id, 0, 0, null);
      return { firm: firm.name, ordersPending: 0, cellsUpdated: 0, rowsAppended: 0 };
    }
    const sheetId = await sheetIdOrThrow(env);
    const token = await getAccessToken(env.GOOGLE_SERVICE_ACCOUNT_JSON);
    const sheet = await readTab(token, sheetId, firm.sheetTab);
    if (!sheet[0]?.some((h) => h.trim().toLowerCase() === "sub-order id")) {
      throw new Error(`Tab "${firm.sheetTab}" has no "Sub-order ID" column in row 1.`);
    }
    const plan = buildSheetPlan(sheet, orders, firm.name, formatSheetDate(Date.now()));
    await writeCells(token, sheetId, firm.sheetTab, plan.updates);
    await appendRows(token, sheetId, firm.sheetTab, plan.appends);
    await markSynced(env.DB, firm.name, plan.notesWritten);
    await finishRun(env, run?.id, plan.updates.length, plan.appends.length, null);
    return {
      firm: firm.name,
      ordersPending: orders.length,
      cellsUpdated: plan.updates.length,
      rowsAppended: plan.appends.length,
      missingColumns: plan.missingColumns.length ? plan.missingColumns : undefined,
    };
  } catch (err) {
    await finishRun(env, run?.id, 0, 0, err instanceof Error ? err.message : String(err));
    throw err;
  } finally {
    await releaseLock(env.DB, lock);
  }
}

export async function syncAll(env: Env, trigger: string): Promise<(SyncResult | { firm: string; error: string })[]> {
  const out: (SyncResult | { firm: string; error: string })[] = [];
  for (const f of await listFirms(env.DB, true)) {
    try {
      out.push(await syncFirm(env, f.name, trigger));
    } catch (err) {
      out.push({ firm: f.name, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return out;
}

/** Checks that the service account can open every firm's tab and that the columns are there. */
export async function testSheet(env: Env) {
  const sheetId = await sheetIdOrThrow(env);
  const token = await getAccessToken(env.GOOGLE_SERVICE_ACCOUNT_JSON);
  const results = [];
  for (const f of await listFirms(env.DB)) {
    try {
      const rows = await readTab(token, sheetId, f.sheetTab);
      const header = (rows[0] ?? []).map((h) => h.trim().toLowerCase());
      const missing = COLUMNS.map((c) => c.header).filter((h) => !header.includes(h.toLowerCase()));
      results.push({ firm: f.name, tab: f.sheetTab, ok: missing.length === 0, rows: Math.max(rows.length - 1, 0), missing });
    } catch (err) {
      results.push({ firm: f.name, tab: f.sheetTab, ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return results;
}

async function finishRun(env: Env, id: number | undefined, cells: number, rows: number, error: string | null) {
  if (id === undefined) return;
  await env.DB.prepare(
    "UPDATE sync_runs SET finished_at = ?, cells_updated = ?, rows_appended = ?, error = ? WHERE id = ?",
  )
    .bind(new Date().toISOString(), cells, rows, error, id)
    .run();
}
