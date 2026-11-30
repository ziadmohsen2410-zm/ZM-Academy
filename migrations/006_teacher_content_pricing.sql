-- Preserve teacher-proposed pricing on content awaiting administrator review.
ALTER TABLE teacher_content_submissions ADD COLUMN price REAL NOT NULL DEFAULT 0;
ALTER TABLE teacher_content_submissions ADD COLUMN is_free INTEGER NOT NULL DEFAULT 0;
