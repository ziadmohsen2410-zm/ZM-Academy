-- First no-key public research adapter: Wikipedia only.
-- Safe to apply more than once; this migration does not enable any paid provider.
INSERT OR IGNORE INTO catalog_entries(kind,item_key,label,enabled)
VALUES ('providers','wikipedia-public-api','Wikipedia Public API',1);

CREATE TABLE IF NOT EXISTS research_rate_limits (
  user_id TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0 CHECK(request_count >= 0),
  PRIMARY KEY(user_id, window_start),
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_zmai_research_rate_limits_window
  ON research_rate_limits(window_start);
