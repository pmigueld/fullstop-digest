-- Only adds to the schema. Existing tables, columns and rows are left as they are.
-- post_id is the status ID from the link. It is generated, so inserts into items do not name it.
ALTER TABLE items ADD COLUMN post_id TEXT GENERATED ALWAYS AS (
  rtrim(substr(replace(url, '.com/status/', '.com/-/'), instr(replace(url, '.com/status/', '.com/-/'), '/status/') + 8,
    instr(substr(replace(url, '.com/status/', '.com/-/'), instr(replace(url, '.com/status/', '.com/-/'), '/status/') + 8) || '?', '?') - 1), '/')
) VIRTUAL;

CREATE INDEX IF NOT EXISTS idx_items_post_id ON items (post_id);

CREATE TABLE IF NOT EXISTS post_state (
  post_id TEXT PRIMARY KEY,
  read_at TEXT,
  saved_at TEXT,
  saved_date TEXT,
  saved_item TEXT
);

CREATE INDEX IF NOT EXISTS idx_post_state_saved
ON post_state (saved_at DESC, post_id)
WHERE saved_at IS NOT NULL;

INSERT INTO post_state (post_id, read_at, saved_at)
SELECT pid, MAX(read_at), MAX(saved_at)
FROM (
  SELECT rtrim(substr(replace(url, '.com/status/', '.com/-/'), instr(replace(url, '.com/status/', '.com/-/'), '/status/') + 8,
      instr(substr(replace(url, '.com/status/', '.com/-/'), instr(replace(url, '.com/status/', '.com/-/'), '/status/') + 8) || '?', '?') - 1), '/') AS pid,
    read_at,
    saved_at
  FROM item_state
  WHERE read_at IS NOT NULL OR saved_at IS NOT NULL
)
WHERE pid <> ''
GROUP BY pid;

UPDATE post_state
SET saved_date = (
      SELECT d.date
      FROM items i JOIN digests d ON d.id = i.digest_id
      WHERE i.post_id = post_state.post_id
      ORDER BY d.date DESC, i.position ASC
      LIMIT 1
    ),
    saved_item = (
      SELECT json_object(
        'title', i.title, 'url', i.url, 'author', i.author, 'summary', i.summary,
        'why_it_matters', i.why_it_matters, 'topic', i.topic, 'caveats', i.caveats,
        'caveat_note', i.caveat_note, 'engagement', i.engagement,
        'media_thumbnail_url', i.media_thumbnail_url
      )
      FROM items i JOIN digests d ON d.id = i.digest_id
      WHERE i.post_id = post_state.post_id
      ORDER BY d.date DESC, i.position ASC
      LIMIT 1
    )
WHERE saved_at IS NOT NULL;

-- A post that no digest has any more has no content left to copy. Its link stays in item_state.
UPDATE post_state SET saved_at = NULL WHERE saved_item IS NULL;
DELETE FROM post_state WHERE read_at IS NULL AND saved_at IS NULL;

CREATE TABLE IF NOT EXISTS digest_revisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  replaced_at TEXT NOT NULL,
  body TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_digest_revisions_date ON digest_revisions (date, id);
