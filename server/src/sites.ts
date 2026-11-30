import type { Platform } from "./types.js";

export const SITES: { platform: Platform; origin: string }[] = [
  { platform: "Meesho", origin: "https://supplier.meesho.com/" },
  { platform: "Flipkart", origin: "https://seller.flipkart.com/" },
  { platform: "Amazon", origin: "https://sellercentral.amazon.in/" },
];

export const platformOfUrl = (url: string): Platform | null => SITES.find((s) => url.startsWith(s.origin))?.platform ?? null;
