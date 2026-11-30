/**
 * Remote control of paired browsers. Each extension checks in every 30 seconds
 * (every few seconds while syncing): it reports what it is doing, and gets back
 * changed settings and any command clicked on the admin page.
 */

export type CommandType = "recent" | "full" | "stop";
export const COMMANDS: CommandType[] = ["recent", "full", "stop"];

/** A command nobody picked up in this time is dropped, so a closed browser doesn't sync hours later. */
export const COMMAND_TTL_MS = 10 * 60_000;
/** A browser that checked in this recently is online (allows two missed check-ins). */
export const ONLINE_WITHIN_MS = 90_000;

export interface Command {
  id: string;
  type: CommandType;
}

export interface SyncSummary {
  at: string;
  mode: "recent" | "full";
  trigger: string;
  ok: boolean;
  stopped: boolean;
  error: string | null;
  /** A part of the sync that failed while the rest worked (Flipkart). */
  warning: string | null;
  ordersSeen: number;
}

export interface DeviceReport {
  version: string;
  configVersion: string;
  running: boolean;
  progress: { mode: "recent" | "full"; step: number; total: number; page: string; phase: string; ordersSeen: number } | null;
  lastSync: SyncSummary | null;
  lastFullAt: string | null;
}

const text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
const count = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
const mode = (v: unknown): "recent" | "full" => (v === "full" ? "full" : "recent");
const object = (v: unknown) => (v && typeof v === "object" ? (v as Record<string, unknown>) : null);

/** Keeps only the expected fields, at bounded sizes. */
export function cleanReport(input: unknown): DeviceReport {
  const v = object(input) ?? {};
  const running = v.running === true;
  const p = object(v.progress);
  const l = object(v.lastSync);
  return {
    version: text(v.version, 20),
    configVersion: text(v.configVersion, 64),
    running,
    progress:
      running && p
        ? {
            mode: mode(p.mode),
            step: count(p.step),
            total: count(p.total),
            page: text(p.page, 80),
            phase: text(p.phase, 120),
            ordersSeen: count(p.ordersSeen),
          }
        : null,
    lastSync: l
      ? {
          at: text(l.at, 30),
          mode: mode(l.mode),
          trigger: text(l.trigger, 20),
          ok: l.ok === true,
          stopped: l.stopped === true,
          error: text(l.error, 400) || null,
          warning: text(l.warning, 400) || null,
          ordersSeen: count(l.ordersSeen),
        }
      : null,
    lastFullAt: text(v.lastFullAt, 30) || null,
  };
}

/** The command still waiting for a browser, or null when there is none or it is too old. */
export function pendingCommand(
  row: { command: string | null; command_id: string | null; command_at: string | null },
  now = Date.now(),
): Command | null {
  if (!row.command || !row.command_id || !row.command_at) return null;
  if (!COMMANDS.includes(row.command as CommandType)) return null;
  if (now - Date.parse(row.command_at) > COMMAND_TTL_MS) return null;
  return { id: row.command_id, type: row.command as CommandType };
}

export function isOnline(lastSeenAt: string | null, now = Date.now()): boolean {
  return Boolean(lastSeenAt) && now - Date.parse(lastSeenAt!) <= ONLINE_WITHIN_MS;
}

interface DbBrowser {
  id: string;
  firm: string;
  label: string;
  created_at: string;
  paired_at: string | null;
  last_seen_at: string | null;
  revoked_at: string | null;
  pair_expires_at: string | null;
  has_key: number;
  report: string | null;
  command: string | null;
  command_id: string | null;
  command_at: string | null;
}

function parseReport(s: string | null): DeviceReport | null {
  if (!s) return null;
  try {
    return JSON.parse(s) as DeviceReport;
  } catch {
    return null;
  }
}

/** Every browser as the admin page shows it, with totals. No key or code hashes leave the database. */
export async function listBrowsers(db: D1Database, configVersions: Map<string, string>) {
  const { results } = await db
    .prepare(
      `SELECT id, firm, label, created_at, paired_at, last_seen_at, revoked_at, pair_expires_at,
         key_hash IS NOT NULL AS has_key, report, command, command_id, command_at
       FROM devices ORDER BY created_at`,
    )
    .all<DbBrowser>();
  const now = Date.now();
  const devices = results.map((r) => {
    const paired = r.has_key === 1 && !r.revoked_at;
    const report = paired ? parseReport(r.report) : null;
    const online = paired && isOnline(r.last_seen_at, now);
    return {
      id: r.id,
      firm: r.firm,
      label: r.label,
      paired_at: r.paired_at,
      last_seen_at: r.last_seen_at,
      revoked_at: r.revoked_at,
      pair_expires_at: r.pair_expires_at,
      paired,
      online,
      report,
      settingsCurrent: report ? report.configVersion === configVersions.get(r.firm) : false,
      pending: paired ? (pendingCommand(r, now)?.type ?? null) : null,
    };
  });
  return {
    devices,
    counts: {
      paired: devices.filter((d) => d.paired).length,
      online: devices.filter((d) => d.online).length,
      syncing: devices.filter((d) => d.online && d.report?.running).length,
    },
  };
}

/** Queues a command for one paired browser, or all of them. A newer command replaces a waiting one. */
export async function queueCommand(db: D1Database, type: CommandType, deviceId: string | null): Promise<number> {
  const res = await db
    .prepare(
      `UPDATE devices SET command = ?1, command_id = ?2, command_at = ?3
       WHERE key_hash IS NOT NULL AND revoked_at IS NULL AND (?4 IS NULL OR id = ?4)`,
    )
    .bind(type, crypto.randomUUID(), new Date().toISOString(), deviceId)
    .run();
  return res.meta.changes;
}

/** Saves a check-in, clears the command it acknowledges and returns the one still waiting. */
export async function recordCheckIn(
  db: D1Database,
  deviceId: string,
  report: DeviceReport,
  ack: string | null,
): Promise<Command | null> {
  const row = await db
    .prepare(
      `UPDATE devices SET report = ?1,
         command = CASE WHEN command_id = ?2 THEN NULL ELSE command END,
         command_at = CASE WHEN command_id = ?2 THEN NULL ELSE command_at END,
         command_id = CASE WHEN command_id = ?2 THEN NULL ELSE command_id END
       WHERE id = ?3 RETURNING command, command_id, command_at`,
    )
    .bind(JSON.stringify(report), ack, deviceId)
    .first<{ command: string | null; command_id: string | null; command_at: string | null }>();
  return row ? pendingCommand(row) : null;
}
