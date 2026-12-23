-- An accidental station scan can be undone once. The undo is a compensating journal
-- entry that names the scan it reverts; the unique index makes a second undo, or a
-- retried request, impossible to apply twice.
ALTER TABLE inventory_events ADD COLUMN reverts_event_id TEXT;
CREATE UNIQUE INDEX idx_events_reverts ON inventory_events(reverts_event_id);
