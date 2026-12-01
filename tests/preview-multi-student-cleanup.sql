-- Extra cleanup for the dedicated Preview-only multi-student capacity fixture.
DELETE FROM student_sessions WHERE student_id IN (SELECT id FROM students WHERE phone LIKE '0100000002_');
DELETE FROM account_devices WHERE account_type='student' AND account_id IN (SELECT id FROM students WHERE phone LIKE '0100000002_');
DELETE FROM student_devices WHERE student_id IN (SELECT id FROM students WHERE phone LIKE '0100000002_');
DELETE FROM student_subjects WHERE student_id IN (SELECT id FROM students WHERE phone LIKE '0100000002_');
DELETE FROM student_accounts WHERE username LIKE 'preview_multi_%';
DELETE FROM students WHERE phone LIKE '0100000002_';
