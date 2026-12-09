-- App push tokens (Firebase Cloud Messaging) for the Android apps.
-- Additive only: one new table plus one index, both IF NOT EXISTS. No existing
-- table, column or row is touched, so applying this cannot change current data.
-- The Worker already creates this table on first use; creating it here means the
-- first phones to register never race each other with concurrent DDL.
CREATE TABLE IF NOT EXISTS fcm_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_type TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  token TEXT NOT NULL,
  platform TEXT NOT NULL DEFAULT 'android',
  user_agent TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_success_at TEXT,
  fail_count INTEGER NOT NULL DEFAULT 0,
  UNIQUE(user_type,user_id,token)
);
CREATE INDEX IF NOT EXISTS idx_fcm_tokens_user ON fcm_tokens(user_type,user_id);
