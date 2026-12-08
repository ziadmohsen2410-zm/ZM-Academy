-- Reversible account archive for students, parents, and teacher accounts.
-- Additive only: one nullable column per account table. NULL means "not archived",
-- so every existing row keeps exactly its current behaviour until an administrator
-- archives it. The Worker also adds these columns through ensureColumn(), which
-- inspects PRAGMA table_info first, so applying this file twice is harmless.
ALTER TABLE students ADD COLUMN archived_at TEXT;
ALTER TABLE parents ADD COLUMN archived_at TEXT;
ALTER TABLE admin_users ADD COLUMN archived_at TEXT;
