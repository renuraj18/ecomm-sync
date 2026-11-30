// The seller sites besides Meesho (whose pages come from the server). Each is
// read in a full sync, one at a time, in a background tab. Meesho's own steps
// are in background.js.

const ORDER_TABS = ["To Accept", "To Pack", "To Dispatch", "In Transit", "Pending Service", "Completed Orders"];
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
      ...ORDER_TABS.map((tab) => ({ label: tab, path: "/index.html#dashboard/my-orders", clicks: [tab, "Order ID"] })),
      { label: "Returns", path: "/index.html#dashboard/returnsV2?tab=all_returns&state=all" },
      ...CLAIM_TABS.map((tab) => ({ label: `Claims: ${tab}`, path: "/index.html#dashboard/payments/spf", clicks: [tab] })),
      { label: "Cancellations", path: "/index.html#dashboard/cancelled_orders" },
    ],
  },
  {
    id: "amazon",
    name: "Amazon",
    origin: "https://sellercentral.amazon.in",
    accountKey: "amazonAccount",
    signedIn: (url) => url.startsWith("https://sellercentral.amazon.in/") && !/\/ap\/|signin/i.test(url),
    // Addresses only: nothing is clicked on Amazon.
    pages: [
      ...["unshipped", "shipped", "canceled"].flatMap((status) =>
        ["easyship", "selfship"].map((how) => ({
          label: `${status} (${how === "easyship" ? "Easy Ship" : "Self Ship"})`,
          path: `/orders-v3/mfn/${status}/${how}?page=1&date-range=last-30`,
        })),
      ),
      { label: "Returns", path: "/manage/returns/mfn" },
      { label: "Claims", path: "/gp/chargebacks/home.html" },
    ],
  },
];

export const platformOf = (url) => PLATFORMS.find((p) => url.startsWith(p.origin + "/")) || null;
