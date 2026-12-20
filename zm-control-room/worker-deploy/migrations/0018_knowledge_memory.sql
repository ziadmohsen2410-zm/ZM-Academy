-- Memory: the material an account teaches ZM AI, and the passages an answer can
-- draw on. Every row is scoped to one account; nothing here is shared, and the
-- owner's own material is stored exactly like anyone else's, under his account.
CREATE TABLE IF NOT EXISTS knowledge_items (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('note','link','file','image','video')),
  title TEXT NOT NULL,
  source_url TEXT,
  source_name TEXT,
  content TEXT NOT NULL,
  char_count INTEGER NOT NULL DEFAULT 0 CHECK(char_count >= 0),
  chunk_count INTEGER NOT NULL DEFAULT 0 CHECK(chunk_count >= 0),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_zmai_knowledge_items_user
  ON knowledge_items(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS knowledge_chunks (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK(ordinal >= 0),
  text TEXT NOT NULL,
  -- base64 float32 of the passage's vector, or NULL when no embedding model was
  -- reachable. A NULL here only costs recall, never an error.
  embedding TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(item_id) REFERENCES knowledge_items(id) ON DELETE CASCADE,
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_zmai_knowledge_chunks_user
  ON knowledge_chunks(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_zmai_knowledge_chunks_item
  ON knowledge_chunks(item_id, ordinal);

-- Video learning is a subscriber feature; images, notes, pages and files are
-- open to every account. The catalog row is what a grant refers to, so the
-- owner grants it to whoever subscribes instead of a separate flag existing.
INSERT OR IGNORE INTO catalog_entries(kind,item_key,label,enabled)
VALUES ('features','files.video','Video learning',1);
