-- Atomic per-user AI request counters, independent of request logging.
CREATE TABLE IF NOT EXISTS ai_rate_limits (
  user_id TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0 CHECK(request_count >= 0),
  PRIMARY KEY(user_id, window_start),
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_zmai_ai_rate_limits_window
  ON ai_rate_limits(window_start);
