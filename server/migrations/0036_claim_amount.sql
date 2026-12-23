-- What a claim pays and the day it was decided, for sites that give them as figures
-- (Meesho gives them only in its reply text, which profit.ts reads).
ALTER TABLE order_claims ADD COLUMN amount REAL;
ALTER TABLE order_claims ADD COLUMN decided TEXT; -- 22-Oct-2026
