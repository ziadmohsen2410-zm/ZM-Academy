-- Free image generation on Workers AI plus its per-minute safety limit.
-- Safe to apply more than once.
CREATE TABLE IF NOT EXISTS ai_image_rate_limits (
  user_id TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0 CHECK(request_count >= 0),
  PRIMARY KEY(user_id, window_start),
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_zmai_ai_image_rate_limits_window
  ON ai_image_rate_limits(window_start);
