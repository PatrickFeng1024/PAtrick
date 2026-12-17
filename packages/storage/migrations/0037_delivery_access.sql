ALTER TABLE delivery_targets ADD COLUMN access_json TEXT
  CHECK (access_json IS NULL OR json_valid(access_json));

CREATE TABLE delivery_merges (
  intent_id TEXT PRIMARY KEY REFERENCES effect_intents(intent_id),
  config_revision INTEGER NOT NULL CHECK(config_revision > 0),
  head_sha TEXT NOT NULL,
  merged_at TEXT NOT NULL
) STRICT;
