-- Saved student AI conversations. Additive only: two new tables plus indexes,
-- nothing existing is touched, no column changes and no data is deleted here.
-- The Worker does not create these tables by itself; they appear when this
-- migration is applied deliberately (staging first, production after approval).
CREATE TABLE IF NOT EXISTS ai_conversations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id INTEGER NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  message_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_message_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_ai_conversations_student ON ai_conversations(student_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS ai_conversation_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER NOT NULL,
  student_id INTEGER NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  provider TEXT,
  model TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_ai_conversation_messages_thread ON ai_conversation_messages(conversation_id, id);
CREATE INDEX IF NOT EXISTS idx_ai_conversation_messages_student ON ai_conversation_messages(student_id, id DESC);
