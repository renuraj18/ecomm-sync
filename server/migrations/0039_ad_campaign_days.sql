-- Meesho shows each campaign's spend, orders and sales only as totals since it began.
-- The first and last totals read each day (India time) are kept, so the Ads page can
-- tell how much was spent in a day. Started from the campaign lists still saved.
CREATE TABLE ad_campaign_days (
  firm TEXT NOT NULL,
  campaign TEXT NOT NULL,
  day TEXT NOT NULL,
  start TEXT NOT NULL,  -- the day the campaign began
  first_at TEXT NOT NULL,
  first_spend REAL NOT NULL,
  first_orders REAL NOT NULL,
  first_sales REAL NOT NULL,
  last_at TEXT NOT NULL,
  last_spend REAL NOT NULL,
  last_orders REAL NOT NULL,
  last_sales REAL NOT NULL,
  PRIMARY KEY (firm, campaign, day)
);

WITH reads AS (
  SELECT c.firm, c.created_at AS at, date(c.created_at, '+330 minutes') AS day,
    CAST(json_extract(x.value, '$.campaign_id') AS TEXT) AS campaign,
    COALESCE(substr(json_extract(x.value, '$.start_date'), 1, 10), '') AS start,
    ROUND(COALESCE(json_extract(x.value, '$.perf_details.budget_utilised'), 0), 2) AS spend,
    COALESCE(json_extract(x.value, '$.perf_details.order_count'), 0) AS orders,
    ROUND(COALESCE(json_extract(x.value, '$.perf_details.revenue'), 0), 2) AS sales
  FROM captures c, json_each(CASE WHEN json_valid(c.body) THEN c.body ELSE '{}' END, '$.data.campaigns') x
  WHERE c.api_url LIKE '%/fetch-campaign-list' AND json_extract(x.value, '$.campaign_id') IS NOT NULL
), ranked AS (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY firm, campaign, day ORDER BY at) AS up,
    ROW_NUMBER() OVER (PARTITION BY firm, campaign, day ORDER BY at DESC) AS down
  FROM reads
)
INSERT INTO ad_campaign_days
SELECT f.firm, f.campaign, f.day, f.start, f.at, f.spend, f.orders, f.sales, l.at, l.spend, l.orders, l.sales
FROM ranked f JOIN ranked l ON l.firm = f.firm AND l.campaign = f.campaign AND l.day = f.day AND l.down = 1
WHERE f.up = 1;
