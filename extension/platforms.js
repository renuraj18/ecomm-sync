// The seller sites besides Meesho (whose pages come from the server). Each is
// read one at a time, in a background tab. A recent sync reads only the pages
// marked recent (open orders and the latest changes); a full sync reads all. Meesho's own steps
// are in background.js.

const RECENT_TABS = ["To Accept", "To Pack", "To Dispatch", "In Transit"];
const ORDER_TABS = ["To Accept", "To Pack", "To Dispatch", "In Transit", "Pending Service", "Completed Orders"];
// These tabs open filtered (To Dispatch shows only "Must Dispatch Today"), so
// their "All (n)" filter is chosen first.
const FILTERED_TABS = ["To Accept", "To Pack", "To Dispatch"];
const CLAIM_TABS = ["Awaiting your Response", "Processing", "Approved", "Closed for No Response", "Not Approved"];

export const PLATFORMS = [
  {
    id: "flipkart",
    name: "Flipkart",
    origin: "https://seller.flipkart.com",
    accountKey: "flipkartAccount",
    signedIn: (url) => url.startsWith("https://seller.flipkart.com/index.html#dashboard"),
    // "clicks" are view tabs only; bridge.js refuses any other label.
    pages: [
      ...ORDER_TABS.map((tab) => ({ label: tab, path: "/index.html#dashboard/my-orders", clicks: FILTERED_TABS.includes(tab) ? [tab, "All", "Order ID"] : [tab, "Order ID"], recent: RECENT_TABS.includes(tab) })),
      { label: "Returns", path: "/index.html#dashboard/returnsV2?tab=all_returns&state=all" },
      ...CLAIM_TABS.map((tab) => ({ label: `Claims: ${tab}`, path: "/index.html#dashboard/payments/spf", clicks: [tab] })),
      { label: "Cancellations", path: "/index.html#dashboard/cancelled_orders", recent: true },
    ],
  },
  {
    id: "amazon",
    name: "Amazon",
    origin: "https://sellercentral.amazon.in",
    accountKey: "amazonAccount",
    // Amazon asks which account and marketplace to use before showing any page.
    choosing: (url) => url.includes("/account-switcher"),
    signedIn: (url) => url.startsWith("https://sellercentral.amazon.in/") && !/\/ap\/|signin/i.test(url),
    // Addresses only: nothing is clicked on Amazon.
    pages: [
      // Easy Ship only.
      ...["unshipped", "shipped", "canceled"].map((status) => ({
        label: `${status[0].toUpperCase()}${status.slice(1)} (Easy Ship)`,
        path: `/orders-v3/mfn/${status}/easyship?page=1&date-range=last-30`,
        recent: true,
      })),
      { label: "Returns", path: "/manage/returns/mfn", recent: true },
      { label: "Claims", path: "/gp/chargebacks/home.html" },
    ],
  },
];

export const platformOf = (url) => PLATFORMS.find((p) => url.startsWith(p.origin + "/")) || null;
