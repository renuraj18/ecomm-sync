import { describe, expect, it } from "vitest";
import { DEFAULT_EXTENSION, defaultRecentFor, fixReturnTabPath, validateExtensionSettings } from "../src/config.js";

describe("recent-sync settings", () => {
  it("guesses a setting for pages saved before it existed", () => {
    expect(defaultRecentFor("/panel/v3/new/fulfillment/{store}/orders/pending")).toBe("all");
    expect(defaultRecentFor("/panel/v3/new/fulfillment/{store}/orders/ready-to-ship")).toBe("all");
    expect(defaultRecentFor("/panel/v3/new/fulfillment/{store}/orders/shipped")).toBe("top");
    expect(defaultRecentFor("/panel/v3/new/fulfillment/{store}/returns/returnTracking-delivered")).toBe("skip");
  });

  it("keeps a valid setting and fills a missing one", () => {
    const v = validateExtensionSettings({
      autoSyncMinutes: 30,
      pageWaitSeconds: 8,
      scrollPages: true,
      fullSyncEveryHours: 12,
      pages: [
        { label: "Shipped", path: "/x/orders/shipped", recent: "skip" },
        { label: "Pending", path: "/x/orders/pending" },
      ],
    });
    expect(v.fullSyncEveryHours).toBe(12);
    expect(v.pages.map((p) => p.recent)).toEqual(["skip", "all"]);
  });

  it("refuses settings that make no sense", () => {
    const base = { autoSyncMinutes: 30, pageWaitSeconds: 8, scrollPages: true };
    expect(() =>
      validateExtensionSettings({ ...base, pages: [{ label: "A", path: "/a", recent: "sometimes" }] }),
    ).toThrow(/all, top or skip/);
    expect(() =>
      validateExtensionSettings({ ...base, pages: [{ label: "A", path: "/a", recent: "skip" }] }),
    ).toThrow(/At least one page/);
    expect(() => validateExtensionSettings({ ...base, fullSyncEveryHours: -1, pages: DEFAULT_EXTENSION.pages })).toThrow(
      /Full sync interval/,
    );
  });
});

describe("Meesho return tab addresses", () => {
  it("corrects the old addresses that load no returns", () => {
    const base = "/panel/v3/new/fulfillment/{store}/returns/returnTracking-";
    expect(fixReturnTabPath(base + "in-transit")).toBe(base + "intransit");
    expect(fixReturnTabPath(base + "out-for-delivery")).toBe(base + "ofd_reverse");
    expect(fixReturnTabPath(base + "delivered")).toBe(base + "completed_delivered");
    expect(fixReturnTabPath(base + "lost")).toBe(base + "completed_lost");
    expect(fixReturnTabPath(base + "completed_delivered")).toBe(base + "completed_delivered");
    expect(fixReturnTabPath("/panel/v3/new/fulfillment/{store}/orders/pending")).toBe("/panel/v3/new/fulfillment/{store}/orders/pending");
  });

  it("uses the real addresses by default", () => {
    const paths = DEFAULT_EXTENSION.pages.map((p) => p.path).filter((p) => p.includes("returnTracking-"));
    expect(paths.every((p) => fixReturnTabPath(p) === p)).toBe(true);
  });
});
