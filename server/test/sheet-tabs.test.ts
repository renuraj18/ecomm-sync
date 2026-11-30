import { describe, expect, it } from "vitest";
import { emptyOrder } from "../src/merge.js";
import { COLUMNS, buildSheetPlan } from "../src/sheet-plan.js";
import { sheetTabFor } from "../src/sites.js";

describe("platform tabs", () => {
  it("names each platform's tab after the firm's Meesho tab", () => {
    const firm = { name: "Shanthi Boutique", sheetTab: "Shanthiboutique Meesho Sync" };
    expect([sheetTabFor(firm, "Meesho"), sheetTabFor(firm, "Flipkart"), sheetTabFor(firm, "Amazon")]).toEqual([
      "Shanthiboutique Meesho Sync", "Shanthiboutique Flipkart Sync", "Shanthiboutique Amazon Sync",
    ]);
    expect(sheetTabFor({ name: "A", sheetTab: "Orders" }, "Amazon")).toBe("A Amazon Sync");
  });

  it("writes the order's platform, keeping an Amazon id as text", () => {
    const header = COLUMNS.map((c) => c.header);
    const order = { ...emptyOrder("A", "405-0000000-0000001"), platform: "Amazon" as const, status: "Pending" };
    const row = buildSheetPlan([header], [order], "A", "30-Nov-2026").appends[0]!;
    expect(row[header.indexOf("Platform")]).toBe("Amazon");
    expect(row[header.indexOf("Sub-order ID")]).toBe("'405-0000000-0000001");
    const again = buildSheetPlan([header, [...row.map((v) => String(v).replace(/^'/, ""))]], [order], "A", "30-Nov-2026");
    expect(again.appends).toEqual([]);
  });
});
