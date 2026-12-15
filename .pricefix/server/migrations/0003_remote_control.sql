-- Remote control: what each paired browser last reported, and the one command
-- (sync, full sync or stop) waiting for it to pick up.
ALTER TABLE devices ADD COLUMN report TEXT;
ALTER TABLE devices ADD COLUMN command TEXT;
ALTER TABLE devices ADD COLUMN command_id TEXT;
ALTER TABLE devices ADD COLUMN command_at TEXT;
