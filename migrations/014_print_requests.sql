-- Print requests: a student asks the academy to print a note instead of
-- downloading it. The admin sends the file itself to the library and the
-- request is marked completed with where it was sent.
CREATE TABLE IF NOT EXISTS print_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id INTEGER NOT NULL,
  material_id INTEGER NOT NULL,
  student_name TEXT NOT NULL DEFAULT '',
  student_phone TEXT NOT NULL DEFAULT '',
  material_title TEXT NOT NULL DEFAULT '',
  subject_name TEXT NOT NULL DEFAULT '',
  grade TEXT NOT NULL DEFAULT '',
  library_name TEXT NOT NULL DEFAULT '',
  library_whatsapp TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  completed_at TEXT,
  completed_by TEXT,
  sent_to_name TEXT NOT NULL DEFAULT '',
  sent_to_whatsapp TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_print_requests_status ON print_requests(status, id DESC);
