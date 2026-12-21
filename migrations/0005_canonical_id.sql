ALTER TABLE items ADD COLUMN input_key TEXT;
ALTER TABLE items ADD COLUMN canonical_id TEXT GENERATED ALWAYS AS (
  coalesce(input_key, post_id)
) VIRTUAL;
CREATE INDEX IF NOT EXISTS idx_items_canonical_id ON items (canonical_id);
