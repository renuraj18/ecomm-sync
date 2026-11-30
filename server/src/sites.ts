import type { Platform } from "./types.js";

export const SITES: { platform: Platform; origin: string }[] = [
  { platform: "Meesho", origin: "https://supplier.meesho.com/" },
  { platform: "Flipkart", origin: "https://seller.flipkart.com/" },
  { platform: "Amazon", origin: "https://sellercentral.amazon.in/" },
];

export const platformOfUrl = (url: string): Platform | null => SITES.find((s) => url.startsWith(s.origin))?.platform ?? null;

/**
 * The sheet tab a firm's orders from one platform go to. Meesho uses the tab set
 * on the admin page; the others use the same name with the platform swapped in
 * ("Key2Global Meesho Sync" -> "Key2Global Amazon Sync").
 */
export function sheetTabFor(firm: { name: string; sheetTab: string }, platform: Platform): string {
  if (platform === "Meesho") return firm.sheetTab;
  return /meesho/i.test(firm.sheetTab) ? firm.sheetTab.replace(/meesho/i, platform) : `${firm.name} ${platform} Sync`;
}
