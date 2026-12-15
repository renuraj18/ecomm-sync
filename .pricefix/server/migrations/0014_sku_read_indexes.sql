-- The SKUs tab looks up each SKU's photo and inventory price ignoring case;
-- without matching indexes each lookup read all of the firm's rows.
CREATE INDEX orders_firm_platform_sku_nocase ON orders (firm, platform, TRIM(sku) COLLATE NOCASE);
CREATE INDEX prices_firm_sku_nocase ON prices (firm, sku COLLATE NOCASE);
