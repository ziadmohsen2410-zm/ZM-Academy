// The exam owner picker went empty with no explanation. An empty select reads as "no teachers
// exist", and a teacher account without a profile row can never own an exam, so the picker now
// says what failed and links the accounts to the directory instead of showing nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const worker = fs.readFileSync(new URL('../worker.js', import.meta.url), 'utf8');
const admin = fs.readFileSync(new URL('../admin.html', import.meta.url), 'utf8');
const picker = admin.slice(admin.indexOf('async function loadExamOwners(){'), admin.indexOf('async function loadExams(){'));

test('the picker states a failure instead of rendering an empty list', () => {
  assert.match(picker, /تعذر تحميل قائمة المدرسين/);
  assert.match(picker, /status===403/, 'a permission failure is named');
  assert.match(picker, /مفيش مدرسين في الدليل/, 'an empty directory is named too');
  assert.doesNotMatch(picker, /catch\(e\)\{ \/\* the picker stays empty/, 'the silent catch is gone');
});

test('a teacher account with no profile row is linked, not ignored', () => {
  // The linking lives in a helper now, because the admin list runs it on every read.
  const route = worker.slice(worker.indexOf('async function syncTeacherDirectoryProfiles(env)'), worker.indexOf('async function syncTeacherDirectoryProfiles(env)') + 1800);
  assert.match(route, /FROM admin_users WHERE COALESCE\(role,'super_admin'\)='teacher'/);
  assert.match(route, /SELECT id FROM academy_teacher_profiles WHERE teacher_admin_id=\?/, 'an existing link is respected');
  assert.match(route, /TRIM\(display_name\)=TRIM\(\?\)/, 'an existing profile with the same name is linked rather than duplicated');
  assert.match(route, /INSERT INTO academy_teacher_profiles\(display_name,subject,grade,is_active,teacher_admin_id\)/);
  assert.match(route, /return \{linked, created\};/);
  // The admin list runs it on every read, so nobody has to remember a sync step.
  assert.match(worker, /await syncTeacherDirectoryProfiles\(env\)\.catch\(/);
});

test('the picker calls the sync when the directory comes back empty', () => {
  assert.match(picker, /teacher-directory\/sync/);
  assert.match(picker, /Array\.isArray\(synced\.teachers\)/);
});
