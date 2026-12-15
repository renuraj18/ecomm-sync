/** What needs attention, shown at the top of the admin Overview. */
import { inQuietHours } from "./config.js";
import { formatSheetDate } from "./dates.js";
import { reopenDays, type ClaimRow } from "./today.js";

export interface Problem {
  level: "bad" | "warn";
  text: string;
  /** A time the page shows after the text, in the viewer's own format. */
  at: string | null;
}

export interface AlertInput {
  now: number;
  autoSyncMinutes: number;
  quietFromHour?: number | null;
  quietToHour?: number | null;
  latestExtensionVersion: string;
  browsers: {
    firm: string;
    label: string;
    paired: boolean;
    online: boolean;
    last_seen_at: string | null;
    report: {
      version: string;
      lastSync: { ok: boolean; stopped: boolean; error: string | null; warning: string | null } | null;
    } | null;
  }[];
  firms: { name: string; active: boolean; flipkartAccount: string | null; amazonAccount: string | null }[];
  seen: { firm: string; platform: string; at: string }[];
  /** The latest sheet write of each firm. */
  sheetRuns: { firm: string; started_at: string; error: string | null }[];
  /** Rejected claims that Meesho says can be reopened. */
  claims?: Pick<ClaimRow, "firm" | "ticket" | "status" | "can_reopen" | "reopen_till">[];
}

/** Data counts as old after three missed automatic syncs, and never sooner than this. */
const MIN_STALE_MINUTES = 120;

export function findProblems(i: AlertInput): Problem[] {
  const out: Problem[] = [];
  const add = (level: Problem["level"], text: string, at: string | null = null) => out.push({ level, text, at });
  const active = new Set(i.firms.filter((f) => f.active).map((f) => f.name));

  for (const b of i.browsers) {
    if (!b.paired || !active.has(b.firm)) continue;
    const name = `${b.firm} browser "${b.label || "Unnamed"}"`;
    if (!b.online) add("warn", `${name} is offline. Last seen`, b.last_seen_at);
    const last = b.report?.lastSync;
    if (last && !last.ok && !last.stopped) add("bad", `${name}: last sync failed. ${last.error ?? ""}`.trim());
    if (last?.warning) add("bad", `${name}: ${last.warning}`);
    if (b.report?.version && b.report.version !== i.latestExtensionVersion) {
      add("warn", `${name} runs extension ${b.report.version}. Update it to ${i.latestExtensionVersion}.`);
    }
  }

  // Automatic syncs are paused in quiet hours, so old data is expected then.
  if (i.autoSyncMinutes > 0 && !inQuietHours(i.now, i.quietFromHour, i.quietToHour)) {
    const limit = Math.max(MIN_STALE_MINUTES, i.autoSyncMinutes * 3) * 60_000;
    for (const f of i.firms.filter((x) => x.active)) {
      const sites = ["Meesho", ...(f.flipkartAccount ? ["Flipkart"] : []), ...(f.amazonAccount ? ["Amazon"] : [])];
      for (const platform of sites) {
        const at = i.seen.find((s) => s.firm === f.name && s.platform === platform)?.at;
        if (!at) add("warn", `${f.name}: no data from ${platform} yet.`);
        else if (i.now - Date.parse(at) > limit) add("warn", `${f.name}: ${platform} data is old. Last received`, at);
      }
    }
  }

  for (const r of i.sheetRuns) {
    if (r.error && active.has(r.firm)) add("bad", `${r.firm}: the last sheet write failed. ${r.error}`, r.started_at);
  }
  const today = formatSheetDate(i.now);
  for (const c of i.claims ?? []) {
    const left = reopenDays(c, today);
    if (left === null) continue;
    const when = left === 0 ? "today is the last day" : `by ${c.reopen_till} (${left} day${left === 1 ? "" : "s"} left)`;
    add(left <= 2 ? "bad" : "warn", `${c.firm}: claim ${c.ticket ?? ""} was rejected. Reopen it on Meesho: ${when}.`);
  }
  return out.sort((a, b) => Number(a.level === "warn") - Number(b.level === "warn"));
}
