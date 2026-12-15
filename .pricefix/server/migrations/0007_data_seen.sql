-- When each firm last sent data from each site, so the admin page doesn't have
-- to scan every stored response to show it.
CREATE TABLE data_seen (
  firm TEXT NOT NULL,
  platform TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (firm, platform)
);
INSERT INTO data_seen (firm, platform, at)
  SELECT firm,
    CASE WHEN page_url LIKE 'https://seller.flipkart.com/%' THEN 'Flipkart'
         WHEN page_url LIKE 'https://sellercentral.amazon.in/%' THEN 'Amazon'
         ELSE 'Meesho' END,
    MAX(created_at)
  FROM captures GROUP BY 1, 2;

-- The admin lists look orders up by these.
CREATE INDEX orders_status ON orders (status);
CREATE INDEX orders_order_date ON orders (order_date);
