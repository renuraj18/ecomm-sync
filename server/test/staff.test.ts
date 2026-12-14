import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  addStaff, listStaff, newStaffPin, phoneName, PinError, signOutStaff, staffFromToken, staffLogin, staffMay, updateStaff, type Staff,
} from "../src/staff.js";

/** Just enough of D1 over node:sqlite for these tests. */
function fakeD1(): D1Database {
  const sql = new DatabaseSync(":memory:");
  sql.exec("CREATE TABLE order_events (id INTEGER PRIMARY KEY AUTOINCREMENT, firm TEXT, sub_order_id TEXT, event TEXT, source TEXT, at TEXT)");
  sql.exec(readFileSync(new URL("../migrations/0029_staff.sql", import.meta.url), "utf8"));
  const statement = (query: string, values: unknown[] = []) => ({
    bind: (...v: unknown[]) => statement(query, v),
    first: async () => (sql.prepare(query).get(...(values as never[])) as unknown) ?? null,
    all: async () => ({ results: sql.prepare(query).all(...(values as never[])) }),
    run: async () => ({ meta: { changes: Number(sql.prepare(query).run(...(values as never[])).changes) } }),
  });
  return {
    prepare: (q: string) => statement(q),
    batch: async (list: { run: () => Promise<unknown> }[]) => {
      for (const s of list) await s.run();
      return [];
    },
  } as unknown as D1Database;
}

const ctx = (now: number) => ({ ip: "1.2.3.4", userAgent: "Mozilla/5.0 (Linux; Android 14) Chrome/131.0 Mobile Safari/537.36", now });
const T0 = Date.parse("2026-12-14T05:00:00Z");

async function refused(p: Promise<unknown>): Promise<PinError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof PinError) return e;
    throw e;
  }
  throw new Error("expected the sign-in to be refused");
}

describe("what staff may call", () => {
  const ravi: Staff = { id: 1, name: "Ravi", canStock: true, canMove: false };
  it("allows the board and scans, and stock or moves only with their switch", () => {
    expect(staffMay(ravi, "GET", "/board")).toBe(true);
    expect(staffMay(ravi, "POST", "/packing/scan")).toBe(true);
    expect(staffMay(ravi, "PUT", "/orders/stock")).toBe(true);
    expect(staffMay({ ...ravi, canStock: false }, "PUT", "/orders/stock")).toBe(false);
    expect(staffMay(ravi, "POST", "/orders/move")).toBe(false);
    expect(staffMay({ ...ravi, canMove: true }, "POST", "/orders/move")).toBe(true);
  });
  it("keeps every admin page out", () => {
    for (const [m, p] of [["GET", "/overview"], ["GET", "/staff"], ["POST", "/staff"], ["GET", "/skus"], ["PUT", "/settings"], ["GET", "/market/payments"]]) {
      expect(staffMay(ravi, m!, p!)).toBe(false);
    }
  });
});

describe("staff sign-in", () => {
  it("signs in with the PIN alone and stays signed in for 30 days", async () => {
    const db = fakeD1();
    const { pin } = await addStaff(db, { name: "Ravi" });
    expect(pin).toMatch(/^\d{4}$/);
    const out = await staffLogin(db, { pin, device: "phone-aaaaaaaa" }, ctx(T0));
    expect(out.staff).toMatchObject({ name: "Ravi", canStock: true, canMove: false });
    expect(out.token.startsWith("st_")).toBe(true);
    expect(await staffFromToken(db, out.token, T0 + 29 * 86_400_000)).toMatchObject({ name: "Ravi" });
    expect(await staffFromToken(db, out.token, T0 + 31 * 86_400_000)).toBeNull();
  });

  it("locks a phone after 5 wrong PINs, then lets it try again", async () => {
    const db = fakeD1();
    const { pin } = await addStaff(db, { name: "Ravi" });
    const wrong = pin === "1357" ? "2468" : "1357";
    for (let i = 1; i <= 4; i++) {
      const e = await refused(staffLogin(db, { pin: wrong, device: "phone-aaaaaaaa" }, ctx(T0 + i)));
      expect(e.status).toBe(401);
      expect(e.message).toBe(`Wrong PIN. ${5 - i} ${5 - i === 1 ? "try" : "tries"} left.`);
    }
    expect((await refused(staffLogin(db, { pin: wrong, device: "phone-aaaaaaaa" }, ctx(T0 + 5)))).status).toBe(429);
    // Even the right PIN waits until the lock ends.
    const locked = await refused(staffLogin(db, { pin, device: "phone-aaaaaaaa" }, ctx(T0 + 60_000)));
    expect(locked.message).toMatch(/Try again in 4:\d\d/);
    // Another phone on another network is not locked.
    await staffLogin(db, { pin, device: "phone-bbbbbbbb" }, { ...ctx(T0 + 60_000), ip: "5.6.7.8" });
    await staffLogin(db, { pin, device: "phone-aaaaaaaa" }, ctx(T0 + 6 * 60_000));
  });

  it("stops a turned-off person, signs out their phones, and an old PIN after a new one", async () => {
    const db = fakeD1();
    const { id, pin } = await addStaff(db, { name: "Meena" });
    const { token } = await staffLogin(db, { pin, device: "phone-cccccccc" }, ctx(T0));
    const { pin: newPin } = await newStaffPin(db, { id });
    expect(newPin).not.toBe(pin);
    expect((await refused(staffLogin(db, { pin, device: "phone-cccccccc" }, ctx(T0 + 1)))).status).toBe(401);
    expect(await staffFromToken(db, token, T0 + 2)).not.toBeNull();
    await signOutStaff(db, { id });
    expect(await staffFromToken(db, token, T0 + 3)).toBeNull();
    const again = await staffLogin(db, { pin: newPin, device: "phone-cccccccc" }, ctx(T0 + 4));
    await updateStaff(db, { id, active: false });
    expect(await staffFromToken(db, again.token, T0 + 5)).toBeNull();
    expect((await refused(staffLogin(db, { pin: newPin, device: "phone-cccccccc" }, ctx(T0 + 6)))).message).toMatch(/turned off/);
  });

  it("keeps names unique and lists phones", async () => {
    const db = fakeD1();
    const { pin } = await addStaff(db, { name: "Ravi", canMove: true });
    await expect(addStaff(db, { name: "ravi" })).rejects.toThrow(/already/);
    await expect(addStaff(db, { name: "Admin" })).rejects.toThrow(/Admin/);
    await staffLogin(db, { pin, device: "phone-dddddddd" }, ctx(T0));
    const { staff } = await listStaff(db, T0);
    expect(staff[0]).toMatchObject({ name: "Ravi", canMove: true, active: true, phones: [{ device: "Android · Chrome" }] });
  });
});

describe("phone names", () => {
  it("tells phones apart", () => {
    expect(phoneName("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit Version/17.0 Mobile Safari/604.1")).toBe("iPhone · Safari");
    expect(phoneName("Mozilla/5.0 (Linux; Android 13) SamsungBrowser/23.0 Chrome/115 Mobile Safari/537.36")).toBe("Android · Samsung Internet");
    expect(phoneName(null)).toBe("Phone · Browser");
  });
});
