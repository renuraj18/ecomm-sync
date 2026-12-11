import { listFirms, type Firm } from "./config.js";
import { releaseLock, takeLock } from "./db.js";
import { addTab, copyTab, listTabs } from "./google.js";
import { COLUMNS } from "./sheet-plan.js";
import { SITES, sheetTabFor } from "./sites.js";
import type { Env, Platform } from "./types.js";

/**
 * Adds whatever a sheet is missing: each firm's tab per platform (header row
 * only), then the dashboard tabs, copied from the dashboard source sheet.
 * Existing tabs are never touched. A tab added here gets its stored orders
 * marked as changed, so the next write fills it.
 */

/** The sheet the dashboard tabs are copied from; the service account must be able to read it. */
export const DASHBOARD_SOURCE = "1uGsxYd4ElZJsAIH1AB_jupNXA-8oZd7ztWYqyqLLiAQ";
/** In copy order: each one's formulas read the tabs before it. */
export const DASHBOARD_TABS = ["Combined Orders", "Dashboard Helper", "Dashboard"];

export interface FirmTab {
  firm: string;
  platform: Platform;
  tab: string;
  headers: string[];
}

/** Every platform gets a tab, connected or not: Combined Orders reads all of them. */
export function missingFirmTabs(firms: Pick<Firm, "name" | "sheetTab">[], existing: string[]): FirmTab[] {
  const have = new Set(existing.map((t) => t.toLowerCase()));
  const out: FirmTab[] = [];
  for (const { platform } of SITES) {
    for (const f of firms) {
      const tab = sheetTabFor(f, platform);
      if (have.has(tab.toLowerCase())) continue;
      have.add(tab.toLowerCase());
      out.push({ firm: f.name, platform, tab, headers: COLUMNS.map((c) => c.header) });
    }
  }
  return out;
}

export async function setUpSheet(env: Env, token: string, sheetId: string): Promise<string[]> {
  // Two firms syncing at once must not both add the same tab.
  if (!(await takeLock(env.DB, "sheet-setup", 120))) return [];
  try {
    const existing = (await listTabs(token, sheetId)).map((t) => t.title);
    const added: string[] = [];
    for (const t of missingFirmTabs(await listFirms(env.DB), existing)) {
      await addTab(token, sheetId, t.tab, t.headers);
      await env.DB.prepare("UPDATE orders SET dirty = 1 WHERE firm = ? AND platform = ?").bind(t.firm, t.platform).run();
      added.push(t.tab);
    }
    const missing = DASHBOARD_TABS.filter((n) => !existing.includes(n));
    if (missing.length && sheetId !== DASHBOARD_SOURCE) {
      const source = await listTabs(token, DASHBOARD_SOURCE);
      for (const name of missing) {
        const from = source.find((t) => t.title === name);
        if (!from) throw new Error(`The dashboard source sheet has no "${name}" tab.`);
        await copyTab(token, DASHBOARD_SOURCE, from.sheetId, sheetId, name, name === "Dashboard" ? 0 : undefined);
        added.push(name);
      }
    }
    return added;
  } finally {
    await releaseLock(env.DB, "sheet-setup");
  }
}
