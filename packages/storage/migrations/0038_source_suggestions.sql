CREATE TABLE source_suggestions (
  suggestion_id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL REFERENCES source_configs(source_id),
  object_id TEXT NOT NULL,
  revision_id TEXT NOT NULL REFERENCES source_revisions(revision_id),
  line INTEGER NOT NULL CHECK(line > 0),
  summary TEXT NOT NULL,
  category TEXT NOT NULL CHECK(category IN ('requirement','todo','fix')),
  status TEXT NOT NULL CHECK(status IN ('pending','approved','dismissed')),
  updated_at TEXT NOT NULL,
  FOREIGN KEY(source_id, object_id) REFERENCES source_objects(source_id, object_id)
) STRICT;

CREATE INDEX source_suggestions_by_revision ON source_suggestions(revision_id,status);
CREATE INDEX source_suggestions_pending ON source_suggestions(source_id,updated_at DESC) WHERE status='pending';
CREATE INDEX idx_spend_consultation_status ON spend_logs(consultation_id,status) WHERE consultation_id IS NOT NULL;
ALTER TABLE question_context ADD COLUMN recommended_option_id TEXT;

UPDATE source_configs SET enabled=0,status='disconnected' WHERE connector_type NOT IN ('github','directory');
