import { describe, expect, it } from "vitest";
import { findProblems, type AlertInput } from "../src/alerts.js";
import { platformOfUrl } from "../src/sites.js";

const now = Date.parse("2026-11-30T10:00:00Z");
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
const browser = (extra: object = {}, lastSync: object | null = { ok: true, stopped: false, error: null, warning: null }) => ({
  firm: "A", label: "pc", paired: true, online: true, last_seen_at: ago(0), report: { version: "1", lastSync: lastSync as never }, ...extra,
});
const input = (extra: Partial<AlertInput> = {}): AlertInput => ({
  now, autoSyncMinutes: 30, latestExtensionVersion: "1", browsers: [browser()],
  firms: [{ name: "A", active: true, flipkartAccount: null, amazonAccount: null }],
  seen: [{ firm: "A", platform: "Meesho", at: ago(10) }], sheetRuns: [], ...extra,
});
const texts = (i: AlertInput) => findProblems(i).map((p) => p.text);

describe("admin problems", () => {
  it("says nothing when all is well", () => {
    expect(findProblems(input())).toEqual([]);
  });

  it("reports a platform warning even when the sync was OK, failures first", () => {
    const i = input({
      browsers: [browser({ online: false }, { ok: true, stopped: false, error: null, warning: "Amazon is asking which account to use." })],
    });
    expect(findProblems(i).map((p) => p.level)).toEqual(["bad", "warn"]);
    expect(texts(i)[0]).toContain("Amazon is asking");
  });

  it("reports failed syncs, old extensions and failed sheet writes, but not stopped syncs", () => {
    expect(texts(input({ browsers: [browser({}, { ok: false, stopped: false, error: "Meesho: signed out", warning: null })] }))[0]).toContain("signed out");
    expect(texts(input({ browsers: [browser({}, { ok: false, stopped: true, error: "Stopped by you", warning: null })] }))).toEqual([]);
    expect(texts(input({ latestExtensionVersion: "2" }))[0]).toContain("Update it to 2");
    expect(texts(input({ sheetRuns: [{ firm: "A", started_at: ago(1), error: "403" }] }))[0]).toContain("403");
  });

  it("reports old or missing data only for sites that are set up", () => {
    expect(texts(input({ seen: [{ firm: "A", platform: "Meesho", at: ago(121) }] }))[0]).toContain("Meesho data is old");
    const flipkart = { name: "A", active: true, flipkartAccount: "shop", amazonAccount: null };
    expect(texts(input({ firms: [flipkart] }))).toEqual(["A: no data from Flipkart yet."]);
    expect(texts(input({ firms: [{ ...flipkart, active: false }] }))).toEqual([]);
    expect(texts(input({ autoSyncMinutes: 0, seen: [] }))).toEqual([]);
  });

  it("warns about rejected claims that can still be reopened", () => {
    const claim = (extra: object = {}) => ({ firm: "A", ticket: "77", status: "Rejected", can_reopen: 1, reopen_till: "05-Dec-2026", ...extra });
    const of = (extra?: object) => findProblems(input({ claims: [claim(extra)] }));
    expect(of()[0]).toMatchObject({ level: "warn", text: expect.stringContaining("by 05-Dec-2026 (5 days left)") });
    expect(of({ reopen_till: "30-Nov-2026" })[0]).toMatchObject({ level: "bad", text: expect.stringContaining("today is the last day") });
    expect(of({ reopen_till: "29-Nov-2026" })).toEqual([]);
    expect(of({ status: "Approved" })).toEqual([]);
    expect(of({ can_reopen: 0 })).toEqual([]);
  });

  it("knows which site an address belongs to", () => {
    expect(platformOfUrl("https://sellercentral.amazon.in/x")).toBe("Amazon");
    expect(platformOfUrl("https://example.com/")).toBeNull();
  });
});
