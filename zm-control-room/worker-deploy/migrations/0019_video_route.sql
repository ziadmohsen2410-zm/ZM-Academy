-- Which renderer served a clip, and the one-shot frames handed to a remote one.
ALTER TABLE ai_video_jobs ADD COLUMN route TEXT;

CREATE TABLE IF NOT EXISTS video_frames (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  bytes BLOB NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_zmai_video_frames_created
  ON video_frames(created_at);
