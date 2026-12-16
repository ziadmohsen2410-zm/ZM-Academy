// The exam editor's pickers loaded at parse time, before the saved admin session was
// restored, so they called the API with no token and printed the provider's raw
// "Unauthorized" into the picker. They now wait for the session, retry once, and every
// failure the page shows is a short Arabic sentence.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const admin = fs.readFileSync(new URL('../admin.html', import.meta.url), 'utf8');
const worker = fs.readFileSync(new URL('../worker.js', import.meta.url), 'utf8');
const picker = admin.slice(admin.indexOf('async function loadExamOwners(){'), admin.indexOf('async function loadExams(){'));
const aiChoices = admin.slice(admin.indexOf('async function loadExamAiChoices(){'), admin.indexOf('async function loadExamOwners(){'));

// The mapper is plain JS in the page, so it can be exercised directly.
const mapperSource = admin.slice(admin.indexOf('function arabicApiError('), admin.indexOf('// The page paints before'));
const arabicApiError = new Function(`${mapperSource}; return arabicApiError;`)();

test('no picker fires before the session is restored', () => {
  assert.doesNotMatch(admin, /\nloadExamOwners\(\);\n/, 'the bare parse-time call is gone');
  assert.doesNotMatch(admin, /\nloadExamAiChoices\(\);\n/, 'the AI pickers wait too');
  assert.match(admin, /whenAdminSessionReady\(\(\)=>\{ loadExamOwners\(\); loadExamAiChoices\(\); loadExamBlueprintCoverage\(\); \}\);/);
});

test('boot() releases the pickers only after the session is validated', () => {
  assert.match(admin, /saveCachedAdminProfile\(state\.admin\);\s*\n\s*markAdminSessionReady\(\);/);
});

test('a picker read retries once after the session lands', () => {
  assert.match(admin, /async function apiAfterSessionReady\(path, opts\)\{/);
  assert.match(admin, /await adminSessionWait\(8000\); if\(adminSessionIsReady\) return await api\(path, opts\);/);
  assert.match(picker, /apiAfterSessionReady\('\/api\/admin\/platform\/teacher-directory'\)/);
  assert.match(aiChoices, /apiAfterSessionReady\('\/api\/admin\/subjects'\)/);
});

test('a failed request never reaches the page as the provider word', () => {
  assert.match(admin, /const message=arabicApiError\(\{status:res\.status,message:rawError\}/);
  assert.equal(arabicApiError({ status: 401, message: 'Unauthorized' }), 'انتهت جلسة الدخول. حدّث الصفحة أو سجّل الدخول من جديد.');
  assert.equal(arabicApiError({ status: 403, message: 'Forbidden' }), 'الحساب مش مسموح له بالخطوة دي.');
  assert.doesNotMatch(arabicApiError({ status: 500, message: 'Internal Server Error' }), /[A-Za-z]{4,}/);
  assert.doesNotMatch(arabicApiError({ status: 0, message: 'Invalid JSON' }), /[A-Za-z]{4,}/);
  assert.equal(arabicApiError({ status: 400, message: 'عنوان الاختبار مطلوب' }), 'عنوان الاختبار مطلوب');
});

test('the picker names its failures in Arabic, never e.message', () => {
  assert.match(picker, /arabicApiError\(e,'جرّب تحديث الصفحة\.'\)/);
  assert.doesNotMatch(picker, /\+e\.message/, 'no raw message is concatenated');
  assert.match(aiChoices, /تعذر تحميل قائمة المواد: '\+arabicApiError/);
  assert.doesNotMatch(aiChoices, /catch\(e\)\{ \}/, 'the AI pickers no longer fail silently');
});

test('a role that manages exams may read the directory the picker needs', () => {
  const route = worker.slice(worker.indexOf("if (path.startsWith('/api/admin/platform/teacher-directory')) {"), worker.indexOf("if (path.startsWith('/api/admin/platform/teacher-directory')) {") + 700);
  assert.match(route, /const directoryRead = method === 'GET';/);
  assert.match(route, /hasPerm\(admin\.role,'roles'\) && !hasPerm\(admin\.role,'content'\) && !\(directoryRead && hasPerm\(admin\.role,'exams'\)\)/);
});
