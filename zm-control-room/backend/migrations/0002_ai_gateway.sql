-- ZM AI gateway telemetry and first provider catalog entry.
-- Safe to apply more than once.
CREATE TABLE IF NOT EXISTS ai_requests (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  input_chars INTEGER NOT NULL DEFAULT 0,
  output_chars INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK(status IN ('started','success','failed')),
  latency_ms INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_zmai_ai_requests_user_time
  ON ai_requests(user_id, created_at DESC);
INSERT OR IGNORE INTO catalog_entries(kind,item_key,label,enabled)
VALUES ('providers','cloudflare-workers-ai','Cloudflare Workers AI',1);
