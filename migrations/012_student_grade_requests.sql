-- Moving between grades is a request the academy answers, not a switch the student flips.
-- One row per request keeps the answer on record: who asked, from which grade to which,
-- when it was asked, and who answered it. The student's own grade only changes on approval.
CREATE TABLE IF NOT EXISTS student_grade_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id INTEGER NOT NULL,
  from_grade TEXT NOT NULL DEFAULT '',
  to_grade TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','declined')),
  requested_at TEXT NOT NULL DEFAULT (datetime('now')),
  reviewed_by INTEGER,
  reviewed_at TEXT,
  review_note TEXT
);

CREATE INDEX IF NOT EXISTS idx_student_grade_requests_status ON student_grade_requests(status, id DESC);
CREATE INDEX IF NOT EXISTS idx_student_grade_requests_student ON student_grade_requests(student_id, id DESC);
