-- An exam belongs to exactly one teacher profile, whether a teacher wrote it or an admin picked
-- the profile. Additive only: one nullable column, no default, no data rewritten, so every
-- existing row keeps its current behaviour and an exam with no owner is visible to nobody rather
-- than to a whole grade.
--
-- The Worker also adds this column at request time (ensureExamOwnerColumn checks pragma_table_info
-- first), so a database that already has it is untouched; the production migration workflow skips
-- columns that are already present and records this file in d1_migrations.
ALTER TABLE exams ADD COLUMN owner_teacher_profile_id INTEGER;
