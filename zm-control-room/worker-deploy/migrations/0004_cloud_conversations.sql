-- Account-scoped cloud conversation history. Clients must explicitly opt in before syncing.
CREATE TABLE IF NOT EXISTS user_conversations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  messages_json TEXT NOT NULL,
  message_count INTEGER NOT NULL CHECK(message_count BETWEEN 1 AND 40),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_zmai_conversations_user_updated
  ON user_conversations(user_id, updated_at DESC);
