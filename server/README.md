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
3. Turn on writing under **Google Sheet → Writing to the sheet**, then click **Write to sheet now** on **Overview**.

## Packing marks

On the Overview, orders that are overdue or due today have **Packing done** and **No stock** buttons (`src/marks.ts`). The marks stay in this app: nothing changes on the seller site or in the sheet. Run `pnpm db:migrate:local` (or `:remote`) to add their table.

The **Packing** tab marks an order packed when its courier label is scanned (a USB scanner types the code and presses Enter). It matches the saved tracking number, else the sub-order or order id. Cancelled and shipped orders are warned about, never marked.

## Reports

The admin page's **Reports** tab shows orders per day (30), week (12, Monday to Sunday) or month (12), by firm and platform, with today, this week and this month against the same days of the period before, the top master SKUs, and a CSV download (`src/reports.ts`). Periods starting before the first browser was paired are marked as possibly incomplete.

## SKU master

The admin page's **SKUs** tab maps each firm's seller-site SKUs to master SKUs, which carry a product and a cost (`src/sku-master.ts`). The model is the one in `meesho-pnl`, and its saved master (`/api/master`) can be imported. Mapped orders show their master SKU on the Overview and Activity tabs. Run `pnpm db:migrate:remote` before deploying.

## Flipkart and Amazon (first stage: collecting data)

Enter a firm's seller account name, as the site's header shows it, on the admin page under Firms. Every sync then also reads that site, in its own background tab, before Meesho. A recent sync reads open and newly changed orders (Flipkart: To Accept, To Pack, To Dispatch, In Transit, Cancellations; Amazon: orders). Returns and claims are read only in a full sync, on Meesho too; a full sync reads all of these:

- **Flipkart:** each order tab, All Returns, each claim status and Cancellations. Only those view tabs, their "All (n)" list filter and the Order ID view are clicked (`extension/bridge.js`).
- **Amazon:** unshipped, shipped and cancelled Easy Ship orders, returns and claims, by address only. Nothing is clicked. If Seller Central asks which account to use, the sync stops and says so.

Only the first screen of each page is read. Buyer details are removed in the page. Amazon orders and returns (`src/amazon.ts`) and Flipkart orders and cancellations (`src/flipkart.ts`) are read into orders and shown on the admin page (their stored responses are kept 3 days); Flipkart's returns and claims pages are not read yet. Each platform's orders are written to the firm's own tab, named like its Meesho tab with the platform swapped in (`Key2Global Amazon Sync`); a missing tab is added with its header row. Pages are listed in `extension/platforms.js`.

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
