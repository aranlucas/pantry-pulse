-- A station can upload scans long after they happened. Each scan now carries its
-- age, so a scan made before a count is journaled without changing that count.

-- Set when a scan of unknown age arrived after a count that may already include it.
ALTER TABLE items ADD COLUMN count_doubted_at TEXT;
-- When the scan happened, if the station knew. created_at stays the arrival time.
ALTER TABLE inventory_events ADD COLUMN occurred_at TEXT;
-- The count that already included this change; NULL when the change moved stock.
ALTER TABLE inventory_events ADD COLUMN absorbed_by_count_at TEXT;
