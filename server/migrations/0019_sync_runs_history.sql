-- Sheet sync history is kept for 3 days (the daily cleanup removes the rest) and
-- looked up by firm, so pages that refresh often don't read all of it.
DELETE FROM sync_runs
WHERE started_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-3 days')
  AND id NOT IN (SELECT MAX(id) FROM sync_runs GROUP BY firm);
CREATE INDEX sync_runs_firm ON sync_runs (firm, id);
