-- Video generation: a still plus a motion prompt becomes a short clip.
-- One row per job, because the render outlives a single request and the app
-- asks for the result afterwards. Safe to apply more than once.
INSERT OR IGNORE INTO catalog_entries(kind,item_key,label,enabled)
VALUES ('features','videos.generate','Video generation',1);

CREATE TABLE IF NOT EXISTS ai_video_jobs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('starting','running','ready','failed')),
  prompt TEXT NOT NULL,
  event_id TEXT,
  video_url TEXT,
  error_detail TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_zmai_ai_video_jobs_user
  ON ai_video_jobs(user_id, created_at);

-- One clip per account per minute at most, and a small honest daily budget.
CREATE TABLE IF NOT EXISTS ai_video_rate_limits (
  user_id TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0 CHECK(request_count >= 0),
  PRIMARY KEY(user_id, window_start),
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_zmai_ai_video_rate_limits_window
  ON ai_video_rate_limits(window_start);
