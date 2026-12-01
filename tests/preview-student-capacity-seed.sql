-- Fixtures are restricted to the dedicated Preview D1 database.
INSERT OR REPLACE INTO subjects (id, name, grade)
VALUES (990001, 'Preview Capacity Logic', 'Preview');

INSERT OR REPLACE INTO materials (id, subject_id, title, type, price, is_free, file_key)
VALUES (990003, 990001, 'Preview capacity free lesson', 'lesson', 0, 1, NULL);
