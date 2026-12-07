-- Real latency per chat answer: time to the first visible token and total time.
-- Speed decisions read these rows instead of relying on an impression.
-- Safe to apply more than once.
CREATE TABLE IF NOT EXISTS ai_latency_samples (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  difficulty TEXT NOT NULL DEFAULT '',
  streamed INTEGER NOT NULL DEFAULT 0,
  first_token_ms INTEGER NOT NULL DEFAULT 0,
  total_ms INTEGER NOT NULL DEFAULT 0,
  output_chars INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_zmai_ai_latency_samples_time
  ON ai_latency_samples(created_at DESC);
