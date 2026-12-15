-- Indexes that keep D1 row reads low (the free plan allows 5M a day).

-- The photo of an order with none of its own comes from another order with the
-- same SKU. The lookup compares TRIM(sku), so the index is on that expression;
-- without it every such order read all of the firm's orders.
CREATE INDEX orders_firm_platform_sku ON orders (firm, platform, TRIM(sku));

-- The latest returns and claims, newest change first, stop after 100 rows.
CREATE INDEX orders_updated ON orders (updated_at, sub_order_id);

-- The daily cleanup of old captures reads only the old ones.
CREATE INDEX captures_created ON captures (created_at);
