-- Per-person in-app notifications. Additive only: a new table plus indexes,
-- no change to the existing notifications / notification_reads broadcast tables.
CREATE TABLE IF NOT EXISTS user_notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_type TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'general',
  link_section TEXT,
  is_important INTEGER NOT NULL DEFAULT 0,
  dedupe_key TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  read_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_user_notifications_inbox ON user_notifications(user_type, user_id, id DESC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_notifications_dedupe ON user_notifications(dedupe_key, user_type, user_id) WHERE dedupe_key IS NOT NULL;
