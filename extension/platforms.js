// The seller sites besides Meesho (whose pages come from the server). Each is
// read one at a time, in a background tab. A recent sync reads only the pages
// marked recent (open orders and the latest changes); a full sync reads all. Meesho's own steps
// are in background.js.

const RECENT_TABS = ["To Accept", "To Pack", "To Dispatch", "In Transit"];
// Each order tab and the name the site gives its list.
const ORDER_TABS = {
  "To Accept": "pendingToAccept",
  "To Pack": "pendingToPack",
  "To Dispatch": "pendingToDispatch",
  "In Transit": "inTransit",
  "Pending Service": "pendingService",
  "Completed Orders": "completed",
};
// These tabs open filtered (To Dispatch shows only "Must Dispatch Today"), so
// their "All (n)" filter is chosen first.
const FILTERED_TABS = ["To Accept", "To Pack", "To Dispatch"];
const CLAIM_TABS = ["Awaiting your Response", "Processing", "Approved", "Closed for No Response", "Not Approved"];

/** Flipkart's list of past payouts, with what reached the bank, for the last 90 days. */
function previousPayments() {
  const day = (back) => new Date(Date.now() + 19_800_000 - back * 86_400_000).toISOString().slice(0, 10); // in India
  const query = { start_date: day(90), end_date: day(0), token: "0", page_size: "8" };
  return `/index.html#dashboard/payments/previous-payments?query=${encodeURIComponent(JSON.stringify(query))}`;
}

/** What Flipkart settled on each order placed in the last 90 days: a returned order's is what the return cost. */
function orderSettlements() {
  const day = (back) => new Date(Date.now() + 19_800_000 - back * 86_400_000).toISOString().slice(0, 10); // in India
  const query = { search_param: "", main_tab: "orderItem", sub_tab: "sale,returns", start_date: day(89), end_date: day(0), sort_direction: "desc" };
  return `/index.html#dashboard/payments/order-wise-settlements?query=${encodeURIComponent(JSON.stringify(query))}`;
}

export const PLATFORMS = [
  {
    id: "flipkart",
    name: "Flipkart",
    origin: "https://seller.flipkart.com",
    accountKey: "flipkartAccount",
    signedIn: (url) => url.startsWith("https://seller.flipkart.com/index.html#dashboard"),
    // Order lists ("list") are asked for from the page already open, through the call the
    // page itself makes. An empty tab makes no such call, so "prime" opens one with history.
    // "clicks" (also the way back if asking fails) are view tabs only; bridge.js refuses any other label.
    api: "/orchestrator/graphql",
    prime: "Completed Orders",
    pages: [
      ...Object.entries(ORDER_TABS).map(([tab, status]) => ({ label: tab, path: "/index.html#dashboard/my-orders", clicks: FILTERED_TABS.includes(tab) ? [tab, "All", "Order ID"] : [tab, "Order ID"], recent: RECENT_TABS.includes(tab), list: { status } })),
      { label: "Returns", path: "/index.html#dashboard/returnsV2?tab=all_returns&state=all", also: [{ label: "Returns (whole list)", path: "/napi/graphql", patch: { list: "returns" } }] },
      ...CLAIM_TABS.map((tab) => ({ label: `Claims: ${tab}`, path: "/index.html#dashboard/payments/spf", clicks: [tab] })),
      { label: "Cancellations", path: "/index.html#dashboard/cancelled_orders", recent: true },
      // Stock, payment and ads figures.
      { label: "Listings", path: "/index.html#dashboard/listings-management" },
      { label: "Inventory", path: "/index.html#dashboard/unifiedInventoryNew" },
      { label: "Payments", path: "/index.html#dashboard/payments/account-summary" },
      { label: "Previous payments", get path() { return previousPayments(); } },
      // After Returns, which says whether each one is a customer or a courier return.
      { label: "Order settlements", get path() { return orderSettlements(); }, also: [{ label: "Return charges", path: "/napi/graphql", patch: { list: "settlements" } }] },
      // The ads screen is slow to load, and is the last page read.
      { label: "Ads", path: "/index.html#dashboard/ads/campaigns", seconds: 18 },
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
    // Addresses only: nothing is clicked on Amazon. Order lists ("list") are asked for
    // from the page already open, through the call the page itself makes.
    api: "/orders-api/search",
    pages: [
      // Easy Ship only.
      ...["unshipped", "shipped", "canceled"].map((status) => ({
        label: `${status[0].toUpperCase()}${status.slice(1)} (Easy Ship)`,
        path: `/orders-v3/mfn/${status}/easyship?page=1&date-range=last-30`,
        recent: true,
        list: { orderStatus: status },
      })),
      { label: "Returns", path: "/manage/returns/mfn" },
      { label: "Claims", path: "/safet-claims/ref=xx_safet_dnav_xx", also: [{ label: "Claims (last 90 days)", path: "/safet-claims/list/claim-list" }] },
      // Stock and payment figures. Each listing filter's page gives that filter's count.
      ...["Active", "Inactive", "SearchSuppressed", "OutOfStock"].map((filter) => ({
        label: `Listings: ${filter}`,
        path: `/myinventory/inventory?listingStatus=${filter}&pageSize=${filter === "OutOfStock" ? 50 : 20}`,
      })),
      { label: "Payments", path: "/payments/dashboard/index.html", also: [
        { label: "Payments (all payout types)", path: "/payments/api/groups/" },
        { label: "Return charges", path: "/payments/api/events-view" },
      ] },
      // Amazon's ads site, signed in separately, so its account name is checked again. Its
      // table loads as it is scrolled to, with whatever filters and dates are saved there.
      { label: "Ads", origin: "https://advertising.amazon.in", path: "/campaign-manager/all-campaigns", seconds: 12 },
    ],
  },
];

export const platformOf = (url) => PLATFORMS.find((p) => [p.origin, ...p.pages.map((page) => page.origin)].some((origin) => origin && url.startsWith(origin + "/"))) || null;
