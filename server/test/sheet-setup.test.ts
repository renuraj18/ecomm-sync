import { describe, expect, it } from "vitest";
import { missingFirmTabs } from "../src/sheet-setup.js";

const firms = [
  { name: "Shanthi Boutique", sheetTab: "Shanthiboutique Meesho Sync" },
  { name: "Key2Global", sheetTab: "Key2Global Meesho Sync" },
];

describe("new sheet setup", () => {
  it("adds every firm's tab for every platform", () => {
    const tabs = missingFirmTabs(firms, ["Sheet1"]);
    expect(tabs.map((t) => t.tab)).toHaveLength(6);
    expect(tabs.map((t) => t.headers.length)).toEqual([18, 18, 18, 18, 18, 18]);
  });

  it("leaves tabs the sheet already has", () => {
    const tabs = missingFirmTabs(firms, ["shanthiboutique meesho sync", "Key2Global Amazon Sync"]);
    expect(tabs.map((t) => t.tab)).not.toContain("Shanthiboutique Meesho Sync");
    expect(tabs).toHaveLength(4);
  });
});
