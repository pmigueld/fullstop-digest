CREATE TABLE IF NOT EXISTS prompt_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  instructions TEXT NOT NULL CHECK (length(instructions) BETWEEN 1 AND 16000),
  topics_json TEXT NOT NULL,
  previous_instructions TEXT,
  previous_topics_json TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);
