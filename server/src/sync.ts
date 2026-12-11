import { getFirm, getSheetId, getSheetWrites, listFirms } from "./config.js";
import { dirtyOrders, markSynced, releaseLock, takeLock } from "./db.js";
import { formatSheetDate } from "./dates.js";
import { appendRows, getAccessToken, readTab, writeCells } from "./google.js";
import { COLUMNS, buildSheetPlan } from "./sheet-plan.js";
import { setUpSheet } from "./sheet-setup.js";
import { SITES, sheetTabFor } from "./sites.js";
import type { Env } from "./types.js";

export interface SyncResult {
  firm: string;
  ordersPending: number;
  cellsUpdated: number;
  rowsAppended: number;
  skipped?: string;
  missingColumns?: string[];
}

/** Some tabs failed; the run is already recorded. */
class SheetTabError extends Error {}

async function sheetIdOrThrow(env: Env): Promise<string> {
  const id = await getSheetId(env.DB);
  if (!id) throw new Error("No Google Sheet is set. Add it on the admin page.");
  return id;
}

/** Adds missing tabs. A failure is returned, so tabs that do exist are still written. */
async function setUpSheetIfPossible(env: Env): Promise<string | null> {
  try {
    await prepareSheet(env);
    return null;
  } catch (err) {
    return `Setting up the sheet: ${err instanceof Error ? err.message : String(err)}`;
  }
}

/** Adds the firm tabs and dashboard tabs the sheet doesn't have yet. Returns their names. */
export async function prepareSheet(env: Env): Promise<string[]> {
  const sheetId = await sheetIdOrThrow(env);
  return setUpSheet(env, await getAccessToken(env.GOOGLE_SERVICE_ACCOUNT_JSON), sheetId);
}

/** Writes a firm's changed orders to its tabs, one per platform. */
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
    // Before reading what changed: a tab added here needs all its orders.
    const setupFailure = await setUpSheetIfPossible(env);
    const orders = await dirtyOrders(env.DB, firm.name);
    if (orders.length === 0) {
      await finishRun(env, run?.id, 0, 0, setupFailure);
      if (setupFailure) throw new SheetTabError(setupFailure);
      return { firm: firm.name, ordersPending: 0, cellsUpdated: 0, rowsAppended: 0 };
    }
    const sheetId = await sheetIdOrThrow(env);
    const token = await getAccessToken(env.GOOGLE_SERVICE_ACCOUNT_JSON);
    let cells = 0;
    let rows = 0;
    const missing = new Set<string>();
    const failures: string[] = setupFailure ? [setupFailure] : [];
    // One platform's missing or broken tab doesn't hold back the others.
    for (const { platform } of SITES) {
      const mine = orders.filter((o) => o.platform === platform);
      if (mine.length === 0) continue;
      const tab = sheetTabFor(firm, platform);
      try {
        const sheet = await readTab(token, sheetId, tab);
        if (!sheet[0]?.some((h) => h.trim().toLowerCase() === "sub-order id")) {
          throw new Error(`it has no "Sub-order ID" column in row 1.`);
        }
        const plan = buildSheetPlan(sheet, mine, firm.name, formatSheetDate(Date.now()));
        await writeCells(token, sheetId, tab, plan.updates);
        await appendRows(token, sheetId, tab, plan.appends);
        await markSynced(env.DB, firm.name, plan.notesWritten);
        cells += plan.updates.length;
        rows += plan.appends.length;
        plan.missingColumns.forEach((c) => missing.add(c));
      } catch (err) {
        failures.push(`Tab "${tab}": ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (failures.length) {
      // What was written is recorded; the rest stays waiting for the next run.
      await finishRun(env, run?.id, cells, rows, failures.join(" "));
      throw new SheetTabError(failures.join(" "));
    }
    await finishRun(env, run?.id, cells, rows, null);
    return {
      firm: firm.name,
      ordersPending: orders.length,
      cellsUpdated: cells,
      rowsAppended: rows,
      missingColumns: missing.size ? [...missing] : undefined,
    };
  } catch (err) {
    if (!(err instanceof SheetTabError)) await finishRun(env, run?.id, 0, 0, err instanceof Error ? err.message : String(err));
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
    const platforms = SITES.map((s) => s.platform).filter(
      (p) => p === "Meesho" || (p === "Flipkart" ? f.flipkartAccount : f.amazonAccount),
    );
    for (const platform of platforms) {
      const tab = sheetTabFor(f, platform);
      try {
        const rows = await readTab(token, sheetId, tab);
        const header = (rows[0] ?? []).map((h) => h.trim().toLowerCase());
        const missing = COLUMNS.map((c) => c.header).filter((h) => !header.includes(h.toLowerCase()));
        results.push({ firm: f.name, tab, ok: missing.length === 0, rows: Math.max(rows.length - 1, 0), missing });
      } catch (err) {
        results.push({ firm: f.name, tab, ok: false, error: err instanceof Error ? err.message : String(err) });
      }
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
