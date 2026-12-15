-- The firm's Flipkart and Amazon seller account names, as shown in the seller
-- site's header. Set = the extension reads that platform for this firm.
ALTER TABLE firms ADD COLUMN flipkart_account TEXT;
ALTER TABLE firms ADD COLUMN amazon_account TEXT;
