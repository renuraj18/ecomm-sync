/**
 * Staff sign-in with a PIN. Each staff member has their own 4-digit PIN, which alone says who they
 * are. A phone stays signed in for 30 days. Staff reach only the order board and scan station
 * (see STAFF_PATHS); everything else stays behind the admin password.
 */
import { sha256Hex } from "./db.js";
import { UserError } from "./errors.js";

export const SESSION_DAYS = 30;
/** Wrong PINs in a row on one phone before it is locked, and for how long. */
export const PHONE_TRIES = 5;
export const PHONE_LOCK_MINUTES = 5;
/** Wrong PINs from one network address within NET_WINDOW_MINUTES before it is locked, and for how long. */
export const NET_TRIES = 20;
export const NET_WINDOW_MINUTES = 15;
export const NET_LOCK_MINUTES = 15;
/** Staff session tokens start with this, so they are never mistaken for the admin password. */
export const STAFF_TOKEN_PREFIX = "st_";

/** A sign-in refused: 401 for a wrong PIN, 429 while locked. The message is shown as is. */
export class PinError extends Error {
  constructor(message: string, readonly status: number, readonly lockedUntil: string | null = null) {
    super(message);
  }
}

export interface Staff {
  id: number;
  name: string;
  canStock: boolean;
  canMove: boolean;
}

/** Who is calling the admin API: the owner with the admin password, or a staff member. */
export type Caller = { role: "admin"; name: "Admin" } | ({ role: "staff" } & Staff);

/**
 * What a staff member may call, by "METHOD path" (path after /admin/api), and which switch it needs.
 * Anything not listed here is admin only.
 */
export const STAFF_PATHS: Record<string, "scan" | "stock" | "move"> = {
  "GET /board": "scan",
  "GET /orders/history": "scan",
  "POST /packing/find": "scan",
  "POST /packing/scan": "scan",
  "POST /orders/undo": "scan",
  "POST /orders/pulled": "scan",
  "PUT /orders/stock": "stock",
  "POST /orders/found": "stock",
  "POST /orders/move": "move",
  "GET /returns/tally": "scan",
  "POST /returns/scan": "scan",
  "POST /returns/receive": "scan",
  "POST /returns/undo": "scan",
  "PUT /returns/note": "scan",
};

/** Whether a staff member may make this call. */
export function staffMay(staff: Staff, method: string, path: string): boolean {
  const need = STAFF_PATHS[`${method} ${path}`];
  if (!need) return false;
  if (need === "stock") return staff.canStock;
  if (need === "move") return staff.canMove;
  return true;
}

export const hashPin = (pin: string) => sha256Hex("staff-pin:" + pin);

export function isPin(pin: unknown): pin is string {
  return typeof pin === "string" && /^\d{4}$/.test(pin);
}

function randomPin(): string {
  const n = crypto.getRandomValues(new Uint32Array(1))[0]! % 10000;
  return String(n).padStart(4, "0");
}

function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return STAFF_TOKEN_PREFIX + [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** A PIN nobody else has. */
async function freshPin(db: D1Database): Promise<{ pin: string; hash: string }> {
  for (let i = 0; i < 200; i++) {
    const pin = randomPin();
    // Easy guesses are skipped: all one digit, or a straight run.
    if (/^(\d)\1{3}$/.test(pin) || "0123456789".includes(pin) || "9876543210".includes(pin)) continue;
    const hash = await hashPin(pin);
    const taken = await db.prepare("SELECT 1 FROM staff WHERE pin_hash = ?").bind(hash).first();
    if (!taken) return { pin, hash };
  }
  throw new UserError("Could not find a free PIN. Remove staff you no longer need and try again.");
}

/** "Android · Chrome" from the phone's browser description; only for telling phones apart in the Staff tab. */
export function phoneName(userAgent: string | null): string {
  const ua = userAgent ?? "";
  const os = /iPhone|iPad/.test(ua) ? "iPhone" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows" : /Mac OS/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux" : "Phone";
  const browser = /SamsungBrowser/.test(ua) ? "Samsung Internet" : /EdgA?\//.test(ua) ? "Edge" : /CriOS|Chrome\//.test(ua) ? "Chrome" : /FxiOS|Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "Browser";
  return os + " · " + browser;
}

interface TryRow {
  fails: number;
  first_at: string;
  locked_until: string | null;
}

function waitText(untilIso: string, now: number): string {
  const s = Math.max(1, Math.ceil((Date.parse(untilIso) - now) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/**
 * Signs a phone in with a PIN. Wrong PINs are counted for the phone (its device id) and for the
 * network address, and lock either for a while.
 */
export async function staffLogin(
  db: D1Database,
  input: { pin?: unknown; device?: unknown },
  ctx: { ip: string | null; userAgent: string | null; now?: number },
): Promise<{ token: string; staff: Staff; expiresAt: string }> {
  const now = ctx.now ?? Date.now();
  const nowIso = new Date(now).toISOString();
  const deviceId = typeof input.device === "string" && /^[\w-]{8,64}$/.test(input.device) ? input.device : null;
  const keys = [deviceId ? "phone:" + deviceId : null, ctx.ip ? "net:" + ctx.ip : null].filter((k): k is string => !!k);
  const tries = new Map<string, TryRow>();
  for (const key of keys) {
    const row = await db.prepare("SELECT fails, first_at, locked_until FROM pin_tries WHERE key = ?").bind(key).first<TryRow>();
    if (!row) continue;
    if (row.locked_until && Date.parse(row.locked_until) > now) {
      throw new PinError(`Too many wrong PINs. Try again in ${waitText(row.locked_until, now)}.`, 429, row.locked_until);
    }
    tries.set(key, row);
  }

  const pin = typeof input.pin === "string" ? input.pin.trim() : "";
  const row = isPin(pin)
    ? await db
        .prepare("SELECT id, name, can_stock, can_move, active FROM staff WHERE pin_hash = ?")
        .bind(await hashPin(pin))
        .first<{ id: number; name: string; can_stock: number; can_move: number; active: number }>()
    : null;

  if (!row) {
    let left = PHONE_TRIES;
    let lockedUntil: string | null = null;
    const writes: D1PreparedStatement[] = [];
    for (const key of keys) {
      const isPhone = key.startsWith("phone:");
      const old = tries.get(key);
      const windowMs = (isPhone ? 24 * 60 : NET_WINDOW_MINUTES) * 60_000;
      const fresh = !old || old.locked_until !== null || now - Date.parse(old.first_at) > windowMs;
      const fails = fresh ? 1 : old.fails + 1;
      const limit = isPhone ? PHONE_TRIES : NET_TRIES;
      const lock = fails >= limit ? new Date(now + (isPhone ? PHONE_LOCK_MINUTES : NET_LOCK_MINUTES) * 60_000).toISOString() : null;
      if (lock && (!lockedUntil || lock > lockedUntil)) lockedUntil = lock;
      if (isPhone) left = Math.max(0, limit - fails);
      writes.push(
        db
          .prepare(
            `INSERT INTO pin_tries (key, fails, first_at, locked_until) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT (key) DO UPDATE SET fails = ?2, first_at = CASE WHEN ?5 THEN ?3 ELSE first_at END, locked_until = ?4`,
          )
          .bind(key, fails, nowIso, lock, fresh ? 1 : 0),
      );
    }
    if (writes.length) await db.batch(writes);
    if (lockedUntil) throw new PinError(`Too many wrong PINs. Try again in ${waitText(lockedUntil, now)}.`, 429, lockedUntil);
    throw new PinError(isPin(pin) ? `Wrong PIN. ${left} ${left === 1 ? "try" : "tries"} left.` : "Enter your 4-digit PIN.", 401);
  }
  if (!row.active) throw new PinError("This PIN is turned off. Ask the owner.", 401);

  const token = randomToken();
  const expiresAt = new Date(now + SESSION_DAYS * 86_400_000).toISOString();
  await db.batch([
    db
      .prepare("INSERT INTO staff_sessions (token_hash, staff_id, device, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(await sha256Hex(token), row.id, phoneName(ctx.userAgent), nowIso, expiresAt, nowIso),
    db.prepare("UPDATE staff SET last_used_at = ? WHERE id = ?").bind(nowIso, row.id),
    ...(deviceId ? [db.prepare("DELETE FROM pin_tries WHERE key = ?").bind("phone:" + deviceId)] : []),
  ]);
  return { token, expiresAt, staff: { id: row.id, name: row.name, canStock: !!row.can_stock, canMove: !!row.can_move } };
}

/** The staff member a session token belongs to, or null when it is unknown, expired or turned off. */
export async function staffFromToken(db: D1Database, token: string, now = Date.now()): Promise<Staff | null> {
  if (!token.startsWith(STAFF_TOKEN_PREFIX)) return null;
  const hash = await sha256Hex(token);
  const row = await db
    .prepare(
      `SELECT s.id, s.name, s.can_stock, s.can_move, x.last_seen_at FROM staff_sessions x JOIN staff s ON s.id = x.staff_id
       WHERE x.token_hash = ? AND x.expires_at > ? AND s.active = 1`,
    )
    .bind(hash, new Date(now).toISOString())
    .first<{ id: number; name: string; can_stock: number; can_move: number; last_seen_at: string }>();
  if (!row) return null;
  // Last seen is kept to the nearest 10 minutes, so not every call writes.
  if (now - Date.parse(row.last_seen_at) > 10 * 60_000) {
    const at = new Date(now).toISOString();
    await db.batch([
      db.prepare("UPDATE staff_sessions SET last_seen_at = ? WHERE token_hash = ?").bind(at, hash),
      db.prepare("UPDATE staff SET last_used_at = ? WHERE id = ?").bind(at, row.id),
    ]);
  }
  return { id: row.id, name: row.name, canStock: !!row.can_stock, canMove: !!row.can_move };
}

export async function staffLogout(db: D1Database, token: string) {
  await db.prepare("DELETE FROM staff_sessions WHERE token_hash = ?").bind(await sha256Hex(token)).run();
  return { ok: true };
}

/* ---------------- the admin Staff tab ---------------- */

function cleanName(name: unknown): string {
  const n = typeof name === "string" ? name.trim().replace(/\s+/g, " ") : "";
  if (!n) throw new UserError("Give the staff member a name.");
  if (n.length > 40) throw new UserError("Keep the name under 40 letters.");
  if (/^admin$/i.test(n)) throw new UserError("Pick another name: Admin is used for you.");
  return n;
}

async function nameTaken(db: D1Database, name: string, exceptId: number | null) {
  const row = await db.prepare("SELECT id FROM staff WHERE name = ? COLLATE NOCASE").bind(name).first<{ id: number }>();
  if (row && row.id !== exceptId) throw new UserError(`There is already a staff member called ${name}.`);
}

function idOf(input: { id?: unknown }): number {
  const id = Number(input.id);
  if (!Number.isInteger(id) || id <= 0) throw new UserError("Say which staff member.");
  return id;
}

/** Start of today, India time, as an ISO time. */
function todayStart(now: number): string {
  return new Date(Math.floor((now + 330 * 60_000) / 86_400_000) * 86_400_000 - 330 * 60_000).toISOString();
}

export async function listStaff(db: D1Database, now = Date.now()) {
  const nowIso = new Date(now).toISOString();
  const [{ results: people }, { results: phones }, { results: work }] = await Promise.all([
    db
      .prepare("SELECT id, name, can_stock, can_move, active, created_at, last_used_at FROM staff ORDER BY active DESC, name COLLATE NOCASE")
      .all<{ id: number; name: string; can_stock: number; can_move: number; active: number; created_at: string; last_used_at: string | null }>(),
    db
      .prepare("SELECT staff_id, device, created_at, last_seen_at FROM staff_sessions WHERE expires_at > ? ORDER BY created_at")
      .bind(nowIso)
      .all<{ staff_id: number; device: string | null; created_at: string; last_seen_at: string }>(),
    db
      .prepare(
        `SELECT who, MAX(at) AS last_at, SUM(event = 'label' AND at >= ?1) AS labels, SUM(event = 'packed' AND at >= ?1) AS packed
         FROM order_events WHERE who IS NOT NULL AND who <> 'Admin' GROUP BY who COLLATE NOCASE`,
      )
      .bind(todayStart(now))
      .all<{ who: string; last_at: string | null; labels: number | null; packed: number | null }>(),
  ]);
  const workOf = new Map(work.map((w) => [w.who.toLowerCase(), w]));
  return {
    staff: people.map((p) => {
      const w = workOf.get(p.name.toLowerCase());
      return {
        id: p.id,
        name: p.name,
        canStock: !!p.can_stock,
        canMove: !!p.can_move,
        active: !!p.active,
        createdAt: p.created_at,
        lastUsedAt: p.last_used_at,
        lastStepAt: w?.last_at ?? null,
        today: { labels: w?.labels ?? 0, packed: w?.packed ?? 0 },
        phones: phones.filter((x) => x.staff_id === p.id).map((x) => ({ device: x.device, since: x.created_at, lastSeenAt: x.last_seen_at })),
      };
    }),
  };
}

/** Adds a staff member and gives them a new PIN, which is shown this once. */
export async function addStaff(db: D1Database, input: { name?: unknown; canStock?: unknown; canMove?: unknown }) {
  const name = cleanName(input.name);
  await nameTaken(db, name, null);
  const { pin, hash } = await freshPin(db);
  const row = await db
    .prepare("INSERT INTO staff (name, pin_hash, can_stock, can_move, active, created_at) VALUES (?, ?, ?, ?, 1, ?) RETURNING id")
    .bind(name, hash, input.canStock === false ? 0 : 1, input.canMove === true ? 1 : 0, new Date().toISOString())
    .first<{ id: number }>();
  return { id: row!.id, name, pin };
}

/** Name, switches, and on or off. Turning someone off signs out all their phones. */
export async function updateStaff(db: D1Database, input: { id?: unknown; name?: unknown; canStock?: unknown; canMove?: unknown; active?: unknown }) {
  const id = idOf(input);
  const old = await db.prepare("SELECT name, can_stock, can_move, active FROM staff WHERE id = ?").bind(id).first<{ name: string; can_stock: number; can_move: number; active: number }>();
  if (!old) throw new UserError("That staff member is not here any more. Refresh the page.");
  const name = input.name === undefined ? old.name : cleanName(input.name);
  if (name.toLowerCase() !== old.name.toLowerCase()) await nameTaken(db, name, id);
  const flag = (v: unknown, was: number) => (v === undefined ? was : v ? 1 : 0);
  const active = flag(input.active, old.active);
  await db.batch([
    db.prepare("UPDATE staff SET name = ?, can_stock = ?, can_move = ?, active = ? WHERE id = ?").bind(name, flag(input.canStock, old.can_stock), flag(input.canMove, old.can_move), active, id),
    ...(active ? [] : [db.prepare("DELETE FROM staff_sessions WHERE staff_id = ?").bind(id)]),
  ]);
  return { ok: true };
}

/** A new PIN for someone; the old one stops working. Phones already signed in stay signed in. */
export async function newStaffPin(db: D1Database, input: { id?: unknown }) {
  const id = idOf(input);
  const { pin, hash } = await freshPin(db);
  const res = await db.prepare("UPDATE staff SET pin_hash = ? WHERE id = ?").bind(hash, id).run();
  if (!res.meta.changes) throw new UserError("That staff member is not here any more. Refresh the page.");
  return { pin };
}

export async function signOutStaff(db: D1Database, input: { id?: unknown }) {
  const id = idOf(input);
  await db.prepare("DELETE FROM staff_sessions WHERE staff_id = ?").bind(id).run();
  return { ok: true };
}

/** Removes someone for good. Their name stays on the order history. */
export async function deleteStaff(db: D1Database, input: { id?: unknown }) {
  const id = idOf(input);
  await db.batch([db.prepare("DELETE FROM staff_sessions WHERE staff_id = ?").bind(id), db.prepare("DELETE FROM staff WHERE id = ?").bind(id)]);
  return { ok: true };
}

/** Old sessions and wrong-PIN counts, removed once a day. */
export async function cleanStaff(db: D1Database, now = Date.now()) {
  const nowIso = new Date(now).toISOString();
  await db.batch([
    db.prepare("DELETE FROM staff_sessions WHERE expires_at < ?").bind(nowIso),
    db.prepare("DELETE FROM pin_tries WHERE first_at < ? AND (locked_until IS NULL OR locked_until < ?)").bind(new Date(now - 86_400_000).toISOString(), nowIso),
  ]);
}
