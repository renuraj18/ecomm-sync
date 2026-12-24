-- What the automatic linking of seller SKUs to master SKUs did, and what was said about it.
CREATE TABLE sku_autolink (
  platform TEXT NOT NULL,
  firm TEXT NOT NULL,
  sku TEXT NOT NULL COLLATE NOCASE,
  master_code TEXT NOT NULL COLLATE NOCASE,
  -- linked: linked by itself; undone: unlinked by hand, never linked by itself again;
  -- kept: a link that looked wrong, said to be right.
  state TEXT NOT NULL,
  why TEXT NOT NULL DEFAULT '',
  at TEXT NOT NULL,
  PRIMARY KEY (platform, firm, sku)
);
