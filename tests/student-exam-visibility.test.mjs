// A teacher's published exam reaches that teacher's own students only: the student exam list
// carries the approved-link condition, an academy-authored exam stays academy-wide, and an empty
// list explains itself instead of looking like a bug.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const worker = fs.readFileSync(new URL('../worker.js', import.meta.url), 'utf8');
const page = fs.readFileSync(new URL('../student.html', import.meta.url), 'utf8');

test('the student exam list requires an approved link to the teacher who wrote the exam', () => {
  assert.match(worker, /e\.status='published'/, 'the published rule stays');
  assert.match(worker, /e\.grade=\(SELECT s\.grade FROM students s WHERE s\.id=\?\)/, 'the grade rule stays');
  assert.match(worker, /datetime\(e\.starts_at\)<=datetime\('now'\)/, 'the window rule stays');
  assert.match(worker, /JOIN student_teacher_requests tr ON tr\.teacher_profile_id=tp\.id[\s\S]{0,200}tr\.student_id=\? AND tr\.status='approved'/, 'the approved link is the new condition');
  assert.match(worker, /COALESCE\(au\.role,'super_admin'\)='teacher'/, 'an academy-authored exam is not teacher-scoped');
});

test('an empty exam list explains itself in plain Arabic', () => {
  assert.match(worker, /teacher_linked:teacherLinked/, 'the response says whether a teacher is linked');
  assert.match(worker, /empty_note: exams\.length\?null/, 'and carries the explanation');
  assert.match(worker, /مفيش اختبارات ظاهرة لأن حسابك مش مرتبط بمدرس معتمد/, 'the unlinked case is spelled out');
  assert.match(page, /d\.empty_note/, 'the page shows the note instead of a bare empty line');
});
