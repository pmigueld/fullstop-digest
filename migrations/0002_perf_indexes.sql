ALTER TABLE digests ADD COLUMN item_count INTEGER NOT NULL DEFAULT 0;

UPDATE digests
SET item_count = (SELECT COUNT(*) FROM items WHERE items.digest_id = digests.id);

CREATE INDEX IF NOT EXISTS idx_item_state_saved
ON item_state (saved_at DESC, url)
WHERE saved_at IS NOT NULL;
