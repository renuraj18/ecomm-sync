-- Which seller site an order came from. Only Meesho orders go to the sheet tabs.
ALTER TABLE orders ADD COLUMN platform TEXT NOT NULL DEFAULT 'Meesho';
