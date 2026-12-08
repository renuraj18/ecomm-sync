-- Stock, payment and ads figures from each marketplace, one row per figure.
CREATE TABLE market_facts (
  firm TEXT NOT NULL,
  platform TEXT NOT NULL,  -- meesho, flipkart or amazon
  kind TEXT NOT NULL,
  key TEXT NOT NULL,
  data TEXT NOT NULL,  -- JSON
  at TEXT NOT NULL,    -- when the panel response was received
  PRIMARY KEY (firm, platform, kind, key)
);

-- Page lists saved on the admin page replace the built-in one, so the new pages
-- are added to them once (Flipkart and Amazon pages are in the extension). All are read in a full sync only.
UPDATE settings SET value = json_insert(value,
  '$.pages[#]', json('{"label":"Inventory","path":"/panel/v3/new/services/{store}/inventory","recent":"skip"}'),
  '$.pages[#]', json('{"label":"Out of stock","path":"/panel/v3/new/services/{store}/inventory?tab=active&subtab=out_of_stock","recent":"skip"}'),
  '$.pages[#]', json('{"label":"Payments","path":"/panel/v3/new/payouts/{store}/payments","recent":"skip"}'),
  '$.pages[#]', json('{"label":"Upcoming payments","path":"/panel/v3/new/payouts/{store}/payments/due-payment","recent":"skip"}'),
  '$.pages[#]', json('{"label":"Previous payments","path":"/panel/v3/new/payouts/{store}/payments/previous-payments","recent":"skip"}'),
  '$.pages[#]', json('{"label":"Ads","path":"/panel/v3/new/ads/{store}/advertisement","recent":"skip"}'))
WHERE key = 'extension' AND json_type(value, '$.pages') = 'array';
