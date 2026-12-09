-- The services centre: one feature row for the screen, and a per-account minute
-- budget shared by the keyless public services it calls. Additive only.
INSERT OR IGNORE INTO catalog_entries(kind,item_key,label,enabled)
VALUES ('features','services.center','Services centre',1);

CREATE TABLE IF NOT EXISTS service_rate_limits (
  user_id TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0 CHECK(request_count >= 0),
  PRIMARY KEY(user_id, window_start),
  FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_zmai_service_rate_limits_window
  ON service_rate_limits(window_start);
