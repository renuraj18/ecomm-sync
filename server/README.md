# Server (Cloudflare Worker)

Keeps the order tracker Google Sheet up to date from the Meesho supplier panel, without Claude driving a browser.

```
Chrome profile (Meesho account)          Cloudflare Worker + D1                 Google Sheet
┌──────────────────────────────┐  data  ┌────────────────────────────────┐ API ┌──────────────────────────┐
│ Meesho Sync extension        │ ─────► │ /api/capture → orders table    │ ──► │ <firm> Meesho Sync tab   │
│ reads what the panel loads   │ ◄───── │ /api/config  (settings)        │     │ Combined Orders (VSTACK) │
└──────────────────────────────┘ config │ /admin       (admin page)      │     │ Dashboard                │
                                        └────────────────────────────────┘     └──────────────────────────┘
```

- **The extension** (`extension/`) is installed in each Chrome profile that is signed in to a Meesho account. It records the JSON the panel loads for itself, drops customer details (names, addresses, phone numbers and so on), and sends the rest to the server. During a sync it opens the configured panel pages in a background tab and scrolls them so every row loads. On Meesho it clicks only on payout pages: page numbers, and each order's View Details and its close button.
- **The server** keeps every order in D1, merges updates (a status only moves forward), and writes changed orders to the firm's tab in the sheet: after each extension sync and every 15 minutes.
- **All settings live on the server's admin page** (`/admin`): the sheet, the firms and their tabs, which panel pages to read, how often to sync, and which browsers are paired. The extension only stores the server address and its own key.
- **Syncs are managed from the admin page.** Every paired browser checks in every 30 seconds (every 5 while syncing). The **Sync** tab shows how many are paired, online and syncing, starts or stops a sync on one or all of them, and shows progress. Changed settings are sent at the next check-in. A browser must be open to receive anything; a command not picked up in 10 minutes is dropped.

## One-time setup

### 1. Google service account (lets the server write to the sheet)

1. Open https://console.cloud.google.com, create a project (or pick one), and enable the **Google Sheets API** for it.
2. Go to **IAM & Admin → Service Accounts → Create service account**. No roles are needed.
3. Open the new account, **Keys → Add key → Create new key → JSON**. A `.json` file downloads. Keep it private.
4. Open the order tracker sheet, click **Share**, and add the service account's email (it ends in `iam.gserviceaccount.com`) as an **Editor**.

### 2. Deploy to Cloudflare

From the `server/` folder:

```bash
pnpm install
npx wrangler login
npx wrangler d1 create ecomm-sync
```

Copy the `database_id` it prints into `wrangler.jsonc`, then:

```bash
pnpm db:migrate:remote
npx wrangler secret put ADMIN_TOKEN
npx wrangler secret put GOOGLE_SERVICE_ACCOUNT_JSON < path/to/service-account.json
pnpm deploy
```

`ADMIN_TOKEN` is the admin page password; use a long random string (`openssl rand -hex 24` makes one). Wrangler prints the server address, for example `https://ecomm-sync.<your-subdomain>.workers.dev`.

### 3. Admin page

Open `https://<server>/admin` and sign in with `ADMIN_TOKEN`.

1. **Google Sheet:** share a new sheet with the service account as an Editor, paste its link and click **Save**. Missing tabs are added: each firm's tab per platform (header row), then Combined Orders, Dashboard Helper and Dashboard, copied from the sheet set as `DASHBOARD_SOURCE` in `src/sheet-setup.ts` (the service account must be able to read it). **Create blank template** on the same card does this on demand. Syncs add them too. Existing tabs are never changed. Then **Test sheet access**; each firm's tab should show OK.
2. **Firms:** Shanthi Boutique and Key2Global are already set up with their tabs. Add a firm here when you add a Meesho account.
3. **Browsers:** for each Chrome profile, pick its firm and click **Make pairing code**.

### 4. Install the extension in each Chrome profile

1. In that profile, open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and choose this repo's `extension` folder.
2. The settings page opens. Enter the server address and the pairing code, click **Pair**, and allow Chrome to reach the server.
3. Open the Meesho supplier panel once in that profile so the extension learns the store id.

### 5. First sync, then turn on writing

The server starts in **review mode**: it keeps orders but does not write to the sheet.

1. Click the extension icon, then **Sync now**.
2. On the admin page, open **Activity** and check **Orders read from Meesho**: sub-order ids, SKUs, prices and statuses should match the panel.
3. Turn on writing under **Google Sheet → Writing to the sheet**. The sheet is then written every 15 minutes and after each extension sync.

## Order board (phones and desktop)

Open **/board** (or **Order board** in the admin tabs). Staff sign in there with their own 4-digit PIN from the admin **Staff** tab (a phone stays signed in for 30 days; they reach only the board and scan station, and each step is logged with their name: `src/staff.ts`, migration `0029_staff.sql`). The owner can still use the admin password. It is built for phones: Orders, Scan and To do along the bottom. Every open order is in one stage, kept in `order_steps` with each step logged in `order_events` (`src/marks.ts`, `src/board.ts`, migration `0027_order_board.sql`):

- **New**: every order starts here. Press **In stock** or **No stock** (No stock puts it **On hold** until **Back in stock**).
- **Stock**: print the label (see **Labels to print**), then scan it at the **Label desk** (first scan).
- **Label**: pack it and scan the label again at the **Packing table** (second scan).
- **Packed**: in the pickup pile. A repeat scan is refused and logged, so nothing is packed twice.
- **Dispatched today**: the site says Shipped.

Meesho orders scanned as packed in Meesho's own panel get a packet id; the next sync moves them to Packed by itself (`savePackets` in `src/labels.ts`), and scanning the packet id finds the order. A scan never skips a stage. A label downloaded on Meesho, or scanned, while stock was never confirmed goes to **Needs a check** with **Found stock** (moves it to Label) or **Cancel on site**. **Labels to print** lists only in-stock orders whose label is not downloaded yet. Cards are amber while the order is Pending on the site and green once accepted. The delivery partner chips count open orders per courier. Tap a card for its history and **Undo last step**. The older Orders and Packing tabs still work and read the same steps. Run `pnpm db:migrate:local` (or `:remote`) to add the tables; old packing marks are carried over.

## Packing marks

On the Orders tab, open orders have **Packing done** and **No stock** buttons (`src/marks.ts`). The tab shows one stage at a time: To pack, Ready for pickup (packing done, whatever the seller site says, until the site moves the order on), Overdue, Today pickup (ready on the seller site, due today or overdue), New today, Cancelled (orders cancelled today, whatever their order date) and All. Each order tile on the Overview shows how many of its orders are packed. Orders are listed by the date and time they were placed, newest first. Scanning a label into the search box (or **Scan with camera**) shows that order's status without marking anything. Orders cancelled after they were packed are listed in red on Ready for pickup until **Removed from pile** is pressed. The marks stay in this app: nothing changes on the seller site or in the sheet. Run `pnpm db:migrate:local` (or `:remote`) to add their table.

The **Packing** tab marks an order packing done, which moves it to Ready for pickup, when the barcode on its packing slip is scanned, and shows its status and full photo. A USB scanner types the code and presses Enter; **Scan with camera** uses the browser's barcode reader, or ZXing (`src/vendor`, served at `/zxing.js`) where there is none. It matches the saved tracking number, else the sub-order or order id. The size is shown large; Flipkart and Amazon send none, so it is read from the end of the SKU (`-XL`, `-44`). Full or half sleeve is highlighted for shirts whose SKU or title says which. Orders tab cards show both the same way. Cancelled and shipped orders are warned about, never marked.

## Reports

**Best-selling listings** ranks listing titles by net orders, with their SKUs and the words the titles share (`bestListings` in `src/reports.ts`). The words come from titles, not from buyers' searches.

## Order links

Order ids link to the seller site (`sellerPage` in `src/admin.html`). Amazon opens the order itself. Meesho and Flipkart have no address for one order, so the link copies the id and opens the orders list. The link opens in the current browser, which must be signed in to that firm's account.

## Orders missing from Flipkart's lists

After pickup Flipkart can leave an order out of every list. A Ready to Ship Flipkart order that syncs have not seen on any list for 45 minutes has been picked up (Seller Hub shows it In Transit), so it is marked **Shipped** provisionally, like Meesho and Amazon orders that leave their ready lists; a later Ready to Ship read moves it back, and a cancellation or a real In Transit / Completed read replaces it. A Pending order not seen for 45 minutes keeps its status and shows **Check on Flipkart** instead of an urgency, and is left out of the Overdue and due-for-pickup figures (`src/listed.ts`). Needs migration `0020_order_listed.sql` and the extension reloaded, so that unchanged lists are still sent.

## Net quantity and Meesho exchanges

On the Daily orders page **Net qty** is Qty (every piece ordered in the period), less the cancelled ones and less the pieces that came back in it (whenever they were ordered), plus pieces sent out as exchanges. It is what left stock, so it can be below 0. **Net money** follows it: the value of what left, less the value and return charges of what came back. The Reports tab's net orders do not take returns off.

Meesho lists an exchange (`shipment_type: "exchange"`) under the original sale's sub-order number, with its own date and status. It is kept in `order_exchanges` and never changes the sale. Needs migration `0038_order_exchanges.sql`.

## Return charts

The Returns tab charts returns raised in each of the last four weeks and the average return charge, from the day each return was raised (`order_returns`). Counts are shown, not return rates: Meesho returns often carry no order date to compare against.

Above them, returning parcels are charted by the day the site expects them back: late, each of the next 7 days, and later (`order_expected`, Meesho only so far).

## Claim deadlines

Meesho's claims list also gives the ticket, the latest reply and how long a rejected claim can be reopened (`order_claims`). The Returns tab shows these, claims that can still be reopened first, and the Overview warns until the date passes. Claims are read only in a full sync, so the date shown is as of the last one.

## Reports

The admin page's **Reports** tab shows orders per day (30), week (12, Monday to Sunday) or month (12), by firm and platform, with today, this week and this month against the same days of the period before, the top master SKUs, and a CSV download (`src/reports.ts`). Periods starting before the first browser was paired are marked as possibly incomplete.

## Profit and loss

The **Profit and loss** tab works out profit for any dates up to a year, by order date (`src/profit.ts`): sales of orders shipped and not returned, less product cost (master SKU cost × quantity), marketplace fees, return courier charges, ads, and packing on every order placed. Returned goods are counted as fit to sell again. The page labels what is weak:

- **Fees** are worked out per order from each site's slabs, with GST (`src/fees.ts`, checked on settled orders in December 2026). Amazon: a closing fee, and a commission by product type on pieces above ₹1,000. Flipkart: a fixed fee. Meesho: no commission, only a small charge per order that doesn't follow the price. For Meesho the real amount is used once it is read (see below). Amazon's product type is guessed from the title, and TCS and TDS are left out. When a site changes its slabs, change them there.
- **Typed rates** are kept in `settings` (`profit_rates`): packing, the average Meesho charge, average Amazon shipping, and the share of Meesho sales lost because some orders sell below the saved price.
- **Meesho payments** are read per order in a full sync (`src/order-payments.ts`, migration `0034_order_payments.sql`, extension 0.8.8): orders with no payout day yet, every coming payout, and each past payout day once. Meesho shows the amount as soon as an order ships. What is missing from the saved price, tax credits aside, is Meesho's charge; a gap of ₹25 or more is put down to a lower sale price (Prepaid discount, Wrong/Defective Return Price, or a price changed later) and listed by SKU. Orders not read yet go by the typed rates.
- **Return charges** are read per order in a full sync (needs extension 0.8.7). Meesho gives them on its returns list. Flipkart's is what it settled on a returned order (Order-wise Settlements, last 90 days). Amazon's is every fee it kept on a refunded order (Transaction View, last 90 days): shipping, refund commission and closing fee on a customer's return. On a courier return it gives all of them back, shipping as an entry of its own ("Weight Handling Fees Reversal"), so that charge is normally 0. A return with none read yet shows as "No charge read".
- **Amazon courier returns (RTO)** are on no Amazon returns list. An order whose sale and fees, other than shipping, were all given back is taken as one, from the day of the refund (`chargePatches` in `src/amazon.ts`). It stays "Return in transit" until it is scanned in, because Amazon doesn't say when it arrived.
- **Meesho ads** come from the payouts they were taken from: a payout covers ads up to two days before it.
- **Flipkart and Amazon ads** are only shown as running totals, so each read is kept under its day (`service-charges` and `ad-spend` in `market_facts`) and the increase is spread over the days between reads. Flipkart's are its service charges, most likely ads. Migration `0033_profit_history.sql` starts that history from responses already stored.
- **Ads per master SKU** are each firm's ads on a site, shared equally over its shipped orders there.
- **Claims** add what was paid for approved ones and take off the cost of the goods, approved or rejected; open ones are only shown. On Meesho the amount and day come from its reply (`order_claims.reply`); Flipkart and Amazon give the approved amount and the day it decided (`order_claims.amount`, `decided`), and pay it in a later payout. Amazon's SAFE-T list has no SKU, so a claim on an order the app never saw adds its money but not the cost of the goods. Many claims carry no order date, so a claim counts on the day it was paid, or raised if it wasn't.
- **Other expenses** (rent, salaries, electricity, anything else) are typed on the page and kept in `expenses` (`src/expenses.ts`, migration `0035_expenses.sql`). A month's amount counts by the day, a one-day cost whole on its day, and a shared one is split equally between the active firms. They come off the profit of whole firms only: not when one marketplace is picked, and not in the chart or the marketplace and SKU tables.
- **After later returns** takes off the returns still to come, if orders under 14 days old come back as often as those 14 to 27 days old.

Money settled to the bank goes by payment date; payouts below zero are never sent, so they are not counted. Flipkart or Amazon shows "Check in bank" until its own payout lists have been read for all the chosen dates (needs extension 0.8.5).

## Stock, payments and ads

The **Stock** and **Payments** tabs show each marketplace's own summary figures per firm; the **Ads** tab builds on the same figures (`src/market-facts.ts`). A full sync reads them by opening the panel's own pages; nothing is clicked for them, and nothing reaches the Google Sheet. They need extension 0.8.0 or later.

| | Meesho | Flipkart | Amazon |
|---|---|---|---|
| Stock | counts, out-of-stock products | counts | counts, first 50 out-of-stock products |
| Payments | payout days, 30-day totals | upcoming payout days, outstanding, the bank payouts of the last 90 days | online and cash on delivery payout periods of about three months, balances |
| Ads | totals, first page of campaigns | campaigns (totals added up) | campaigns on advertising.amazon.in (totals added up), with the filters and dates saved there |

The **Ads** tab shows ads cost (with 18% GST) beside orders placed, by day, week or month (`src/ads.ts`). Meesho gives only running totals per campaign, so the first and last totals read each day are kept in `ad_campaign_days` (migration `0039_ad_campaign_days.sql`, which also fills it from the campaign lists still saved) and a day's spend is the difference between two midnights. Days before those reads come from Meesho's payouts. Flipkart's service charges count on the day they show up, and those already there at the first read are left out; Amazon's campaign spend is shared over the days between reads. Run `pnpm db:migrate:remote` before deploying.

## SKU master

The admin page's **SKUs** tab maps each firm's seller-site SKUs to master SKUs, which carry a product and a cost (`src/sku-master.ts`). The model is the one in `meesho-pnl`, and its saved master (`/api/master`) can be imported. The tab has two views: seller-site SKUs (filters, bulk mapping, a typed selling price, price less cost, mapping CSV export and import) and master products (add, edit and delete products and master SKUs). Mapped orders show their master SKU on the Overview and Activity tabs. Run `pnpm db:migrate:remote` before deploying.

Each SKU shows its product photo, taken from its orders (`order_images`); a master SKU uses the photo of its seller SKU with the most orders. A master SKU opens as a full page on a computer and as a sheet from the bottom on a phone. **Relink** there moves one or several ticked seller SKUs to the correct master SKU; the best match it offers is never applied by itself.

**Linking** (`src/sku-match.ts`, table `sku_autolink`) matches seller SKUs to master SKUs from the ones already linked. The signs are: the same SKU linked in another firm or site, the same catalog ID, the same start of the code (`VS-FS`), a title like those of linked SKUs, and the master's name in the title. Only SKUs of the same kind (saree, shirt, couple set, kids, blouse) are compared, and Flipkart's own titles count for little. Every 15 minutes, and after each link made by hand, a seller SKU is linked by itself when at least two signs agree, none disagrees, its price is near the others' and its title names no other product. The rest wait on the **Linking** view with a guess, or as having no match. **Undo**, or unlinking by hand, stays: that SKU is never linked by itself again. Links made by themselves are not learned from, so a wrong one doesn't spread. Links that look wrong are listed there too and only move on a tap; **It is right** takes one off the list. The switch on that view turns automatic linking off (setting `sku_autolink`).

Each seller SKU also keeps its marketplace ID: the Meesho catalog ID, Flipkart FSN or Amazon ASIN (`src/listings.ts`, table `sku_listing`). They are read from responses the extension already sends (Meesho inventory and search pages, Flipkart and Amazon order lists, Amazon's inventory page), so no extension change is needed; **Read all again** on the Sync tab fills them from stored responses. A Meesho order SKU with no match finds its catalog by the product ID in its photo link. IDs show on master SKU rows and can be typed in the edit panel (a typed ID is never replaced by a read; clearing it lets the next read fill it). The **Top performers** view ranks master SKUs by orders that weren't cancelled over the last 7 to 90 days, leaves out those with too many returns, lists each master SKU's IDs once per site, firm and catalog, and exports them as a CSV for ads (`GET /admin/api/skus/top`).

## Flipkart and Amazon (first stage: collecting data)

Enter a firm's seller account name, as the site's header shows it, on the admin page under Firms. Every sync then also reads that site, in its own background tab, before Meesho. A recent sync reads open and newly changed orders (Flipkart: To Accept, To Pack, To Dispatch, In Transit, Cancellations; Amazon: orders). Returns and claims are read only in a full sync, on Meesho too; a full sync reads all of these:

- **Flipkart:** each order tab, All Returns, each claim status and Cancellations. Only those view tabs, their "All (n)" list filter and the Order ID view are clicked (`extension/bridge.js`).
- **Amazon:** unshipped, shipped and cancelled Easy Ship orders, returns and claims, by address only. Nothing is clicked. If Seller Central asks which account to use, the sync stops and says so.

Only the first screen of each page is read. Buyer details are removed in the page. Amazon orders and returns (`src/amazon.ts`) and Flipkart orders and cancellations (`src/flipkart.ts`) are read into orders and shown on the admin page (their stored responses are kept 3 days); Amazon's SAFE-T claims of the last 90 days are asked for from its claims page (extension 0.8.9). Flipkart's returns list says whether each return is from the customer or the courier. Its claims (seller protection fund, SPF) are read from the first page of each claim status, and one on an order from before the sync began adds that order. Each platform's orders are written to the firm's own tab, named like its Meesho tab with the platform swapped in (`Key2Global Amazon Sync`); a missing tab is added with its header row. Pages are listed in `extension/platforms.js`.

## Problems and refreshing

Orders leave **Ready for pickup** when a sync brings the whole ready list of a firm on Meesho or Amazon and they are no longer on it; they are marked Shipped (`src/ready-list.ts`). A partly loaded list changes nothing, and neither does an empty Meesho list. A later sync that shows such an order as cancelled or returned still updates it.

The Overview lists what needs attention (`src/alerts.ts`): offline browsers, failed syncs or platforms, old extensions, old or missing data, and failed sheet writes. The page refreshes itself only while it is visible and has been used in the last 5 minutes.

## Keeping Chrome light

One platform is read at a time, in one background tab, with a pause between pages. Pictures, video and fonts are blocked in that tab only. Responses the extension doesn't need are never read, and the rest are processed when the page is idle.

## If orders are missing or wrong

A sync that fails with "signed in to a different Meesho account" means that Chrome profile's Meesho login doesn't match the firm it is paired with. Use one Chrome profile per account.

Meesho does not document its panel data, so the server reads it by field name (`src/extract.ts`). If a page shows 0 orders under **Activity → Data received from Meesho**, or a column is empty:

1. Click **View** on that response to see what Meesho sent (customer details are already removed).
2. Adjust the field names in `src/extract.ts` and add a test in `test/extract.test.ts`.
3. `pnpm test && pnpm deploy`, then click **Read all again** on the Activity tab. Stored responses (kept 21 days) are read again with the new rules.

If a panel page has moved, change its path under **Extension** on the admin page. No extension update is needed.

## Development

```bash
cp .dev.vars.example .dev.vars        # local ADMIN_TOKEN
pnpm dev:key path/to/service-account.json   # puts the Google key into .dev.vars on one line
pnpm db:migrate:local
pnpm dev                              # http://localhost:8787/admin
pnpm test
pnpm typecheck
```

To point the extension at the local server, pair it with `http://localhost:8787`.

## API

| Route | Who | What |
|---|---|---|
| `POST /api/pair` | extension | Trades a one-time pairing code for a device key |
| `GET /api/config` | extension | Firm, store id, pages, timings |
| `POST /api/check-in` | extension | Reports status; returns changed settings and any admin command |
| `POST /api/capture` | extension | Up to 40 panel responses per call |
| `POST /api/sync` | extension | Writes this firm's changed orders to the sheet |
| `GET /api/status` | extension | Order counts and the last sheet write |
| `/admin/api/*` | admin page | Today's summary, settings, firms, browsers, sync commands, syncs, stored responses |

## Google key errors

| Message | Fix |
|---|---|
| `GOOGLE_SERVICE_ACCOUNT_JSON is not set` | Set the secret (deployed) or run `pnpm dev:key <file>` (local). |
| `... is not valid JSON ... must be on one line` | Locally, run `pnpm dev:key <file>` instead of pasting by hand. Deployed, run `npx wrangler secret put GOOGLE_SERVICE_ACCOUNT_JSON < <file>`. |
| `private_key ... is incomplete` / `changed or cut` | The key was cut while pasting. Use the file itself with one of the commands above. |
| `old RSA format` | Make a new JSON key for the service account in Google Cloud. |
| `Google Sheets 403 ... share the sheet` | Share the sheet with the service account email as an Editor. |

Device keys and pairing codes are stored only as SHA-256 hashes. Removing a browser on the admin page cuts it off at once.
