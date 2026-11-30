-- This database is the dedicated disposable Preview D1 database (wrangler.preview.toml), never production.
-- Clear Preview-only fixtures in child-before-parent order. Admin identities are removed last.
DELETE FROM admin_sessions;

CREATE TABLE IF NOT EXISTS account_devices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_type TEXT NOT NULL CHECK(account_type IN ('student','teacher','parent')),
  account_id INTEGER NOT NULL,
  device_token_hash TEXT NOT NULL,
  device_name TEXT NOT NULL DEFAULT 'جهاز غير معروف',
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('approved','pending','suspended','rejected','revoked')),
  previous_device_id INTEGER,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  reviewed_at TEXT,
  reviewed_by INTEGER,
  UNIQUE(account_type, account_id, device_token_hash)
);
DELETE FROM account_devices
WHERE (account_type='parent' AND account_id IN (SELECT id FROM parents WHERE username='preview_parent'))
   OR (account_type='teacher' AND account_id IN (SELECT id FROM admin_users WHERE username IN ('preview_teacher','preview_teacher_two')))
   OR (account_type='student' AND account_id IN (SELECT id FROM students WHERE id=990001 OR phone='01000000002'));

-- Remove only records owned by this smoke test from the remaining Preview fixtures.
DELETE FROM parent_sessions
WHERE parent_id IN (SELECT id FROM parents WHERE username = 'preview_parent');

DELETE FROM parent_student_links
WHERE parent_id IN (SELECT id FROM parents WHERE username = 'preview_parent');

DELETE FROM parents WHERE username = 'preview_parent';
SELECT 'RESET_MARKER_parent_cleanup' AS marker;

DELETE FROM student_sessions
WHERE student_id IN (
  SELECT id FROM students WHERE id = 990001 OR phone = '01000000002'
);

DELETE FROM student_devices
WHERE student_id IN (
  SELECT id FROM students WHERE id = 990001 OR phone = '01000000002'
);
SELECT 'RESET_MARKER_student_sessions_devices' AS marker;

DELETE FROM student_hidden_purchases
WHERE order_id IN (
  SELECT id FROM orders
  WHERE material_id IN (990001, 990002)
     OR student_id IN (SELECT id FROM students WHERE phone = '01000000002')
)
OR student_id IN (SELECT id FROM students WHERE id = 990001 OR phone = '01000000002');

DELETE FROM preview_material_notes WHERE material_id IN (990001, 990002);

DELETE FROM student_material_progress
WHERE material_id IN (990001, 990002)
   OR student_id IN (SELECT id FROM students WHERE id = 990001 OR phone = '01000000002');

DELETE FROM student_favorites
WHERE material_id IN (990001, 990002)
   OR student_id IN (SELECT id FROM students WHERE id = 990001 OR phone = '01000000002');

DELETE FROM archived_materials WHERE material_id IN (990001, 990002);
DELETE FROM archived_subjects WHERE subject_id = 990001;

DELETE FROM orders
WHERE material_id IN (990001, 990002)
   OR student_id IN (SELECT id FROM students WHERE phone = '01000000002');
SELECT 'RESET_MARKER_orders' AS marker;

DELETE FROM student_subjects
WHERE subject_id = 990001
   OR student_id IN (SELECT id FROM students WHERE id = 990001 OR phone = '01000000002');

-- Remove teacher-linked records before deleting their teacher profiles/accounts.
DELETE FROM student_teacher_requests
WHERE student_id IN (
  SELECT id FROM students WHERE id = 990001 OR phone = '01000000002'
)
OR teacher_profile_id IN (
  SELECT id FROM academy_teacher_profiles
  WHERE teacher_admin_id IN (SELECT id FROM admin_users WHERE username IN ('preview_teacher','preview_teacher_two'))
     OR display_name IN ('Preview Teacher','Preview Teacher Two','أ. زياد محسن')
);

CREATE TABLE IF NOT EXISTS academy_teacher_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,teacher_id INTEGER NOT NULL,student_id INTEGER NOT NULL,
  sender_type TEXT NOT NULL CHECK(sender_type IN ('student','teacher')),body TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),read_at TEXT
);

DELETE FROM academy_teacher_messages
WHERE teacher_id IN (
  SELECT id FROM academy_teacher_profiles
  WHERE teacher_admin_id IN (SELECT id FROM admin_users WHERE username IN ('preview_teacher','preview_teacher_two'))
     OR display_name IN ('Preview Teacher','Preview Teacher Two','أ. زياد محسن')
)
OR student_id IN (SELECT id FROM students WHERE id = 990001 OR phone = '01000000002');

DELETE FROM teacher_content_submissions
WHERE teacher_admin_id IN (SELECT id FROM admin_users WHERE username IN ('preview_teacher','preview_teacher_two'));

DELETE FROM teacher_assignments
WHERE teacher_admin_id IN (SELECT id FROM admin_users WHERE username IN ('preview_teacher','preview_teacher_two'));

DELETE FROM academy_teacher_profiles
WHERE teacher_admin_id IN (SELECT id FROM admin_users WHERE username IN ('preview_teacher','preview_teacher_two'))
   OR display_name IN ('Preview Teacher','Preview Teacher Two','أ. زياد محسن');
SELECT 'RESET_MARKER_teacher_profiles' AS marker;

DELETE FROM student_accounts
WHERE username = 'preview_student'
   OR student_id = 990001;

DELETE FROM students
WHERE id = 990001 OR phone = '01000000002';
SELECT 'RESET_MARKER_students' AS marker;

-- The teacher-content approval flow may create an auto-incremented material ID
-- under the disposable Preview subject. Clean every material belonging to that
-- fixture subject, not only the two fixed IDs, and remove all dependent rows first.
DELETE FROM student_hidden_purchases
WHERE order_id IN (
  SELECT id FROM orders
  WHERE material_id IN (SELECT id FROM materials WHERE subject_id = 990001)
);

DELETE FROM orders
WHERE material_id IN (SELECT id FROM materials WHERE subject_id = 990001);

DELETE FROM student_material_progress
WHERE material_id IN (SELECT id FROM materials WHERE subject_id = 990001);

DELETE FROM student_favorites
WHERE material_id IN (SELECT id FROM materials WHERE subject_id = 990001);

DELETE FROM archived_materials
WHERE material_id IN (SELECT id FROM materials WHERE subject_id = 990001);

DELETE FROM preview_material_notes
WHERE material_id IN (SELECT id FROM materials WHERE subject_id = 990001);

DELETE FROM materials WHERE subject_id = 990001 OR id IN (990001, 990002);
DELETE FROM subjects WHERE id = 990001;
SELECT 'RESET_MARKER_materials_subjects' AS marker;

-- These tables may reference administrator identities; remove them only after all
-- teacher-owned rows have been removed. The Preview database is disposable.
DELETE FROM admin_user_roles;
DELETE FROM admin_sessions;
DELETE FROM admin_users;
SELECT 'RESET_MARKER_admin_users' AS marker;
