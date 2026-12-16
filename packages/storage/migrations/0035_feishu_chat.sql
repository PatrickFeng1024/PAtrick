CREATE TABLE feishu_chat_replies (
  request_id TEXT PRIMARY KEY REFERENCES consultations(request_id) ON DELETE CASCADE,
  binding_hash TEXT NOT NULL,
  auth_epoch INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('waiting', 'unknown', 'sent', 'rejected', 'stale')),
  evidence TEXT,
  updated_at TEXT NOT NULL
) STRICT;

CREATE INDEX feishu_chat_waiting ON feishu_chat_replies(updated_at) WHERE state = 'waiting';
