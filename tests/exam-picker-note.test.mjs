// The red line Ziad saw sat beside a picker that had already filled. A picker failure must be
// said in Arabic, and it must go away by itself once the list it complained about loads.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const admin = fs.readFileSync(new URL('../admin.html', import.meta.url), 'utf8');
const block = admin.slice(admin.indexOf("let examAiPickerNote='';"), admin.indexOf('async function loadExamOwners(){'));
assert.ok(block.includes('async function loadExamAiChoices(){'), 'the picker block was found');
const mapperSource = admin.slice(admin.indexOf('function arabicApiError('), admin.indexOf('// The page paints before'));
const arabicApiError = new Function(`${mapperSource}; return arabicApiError;`)();

function makePicker(responses) {
  const els = {
    '#examAiSubject': { dataset: {}, innerHTML: '', textContent: '', className: '' },
    '#examAiOwner': { dataset: {}, innerHTML: '', textContent: '', className: '' },
    '#examAiMsg': { dataset: {}, innerHTML: '', textContent: '', className: '' },
  };
  const calls = [];
  const apiAfterSessionReady = async (path) => {
    calls.push(path);
    const answer = responses[path];
    if (answer instanceof Error) throw answer;
    return answer;
  };
  const build = new Function('$', 'esc', 'arabicApiError', 'apiAfterSessionReady',
    `${block}; return { loadExamAiChoices, showExamAiPickerNote, clearExamAiPickerNote, note: () => examAiPickerNote };`);
  const api = build((sel) => els[sel] || null, (v) => String(v == null ? '' : v), arabicApiError, apiAfterSessionReady);
  return { els, calls, api };
}

const fail = (status, raw) => {
  const error = new Error(arabicApiError({ status, message: raw }, 'جرّب تحديث الصفحة.'));
  error.status = status;
  error.rawError = raw;
  return error;
};

const okSubjects = { subjects: [{ id: 1, name: 'الفلسفة والمنطق', grade: 'الصف الأول الثانوي' }, { id: 4, name: 'علم النفس وعلم الاجتماع', grade: 'الصف الثاني الثانوي' }] };
const okDirectory = { teachers: [{ id: 1, display_name: 'زياد محسن', subject: 'فلسفه و منطق' }] };

test('a 401 on both pickers is said in Arabic, with no provider word on screen', async () => {
  const { els, api } = makePicker({
    '/api/admin/subjects': fail(401, 'Unauthorized'),
    '/api/admin/platform/teacher-directory': fail(401, 'Unauthorized'),
  });
  await api.loadExamAiChoices();
  const line = els['#examAiMsg'].textContent;
  assert.match(line, /تعذر تحميل قائمة المواد/);
  assert.match(line, /تعذر تحميل قائمة المدرسين/);
  assert.doesNotMatch(line, /Unauthorized/);
  assert.doesNotMatch(line, /[A-Za-z]{4,}/, 'no English word reaches the panel');
  assert.equal(els['#examAiMsg'].className, 'error');
});

test('the line clears itself when the pickers load on the retry', async () => {
  const { els, api } = makePicker({
    '/api/admin/subjects': fail(401, 'Unauthorized'),
    '/api/admin/platform/teacher-directory': fail(401, 'Unauthorized'),
  });
  await api.loadExamAiChoices();
  assert.notEqual(els['#examAiMsg'].textContent, '');

  const second = makePicker({ '/api/admin/subjects': okSubjects, '/api/admin/platform/teacher-directory': okDirectory });
  second.els['#examAiMsg'].textContent = els['#examAiMsg'].textContent;
  second.els['#examAiMsg'].className = 'error';
  second.api.showExamAiPickerNote(els['#examAiMsg'].textContent);
  await second.api.loadExamAiChoices();
  assert.equal(second.els['#examAiMsg'].textContent, '', 'the stale red line is gone');
  assert.equal(second.els['#examAiMsg'].className, '');
  assert.match(second.els['#examAiSubject'].innerHTML, /الفلسفة والمنطق/, 'the subject list is populated');
  assert.match(second.els['#examAiOwner'].innerHTML, /زياد محسن/, 'the teacher list is populated');
});

test('a draft message in the same line is never wiped by a picker refresh', async () => {
  const { els, api } = makePicker({
    '/api/admin/subjects': fail(500, 'Internal Server Error'),
    '/api/admin/platform/teacher-directory': fail(500, 'Internal Server Error'),
  });
  await api.loadExamAiChoices();
  els['#examAiMsg'].textContent = 'تم تجهيز المسودة (اختبار #12)';
  els['#examAiMsg'].className = 'ok';
  els['#examAiSubject'].dataset.loaded = '1';
  els['#examAiOwner'].dataset.loaded = '1';
  await api.loadExamAiChoices();
  assert.equal(els['#examAiMsg'].textContent, 'تم تجهيز المسودة (اختبار #12)');
});

test('an empty directory says so instead of leaving a silent empty select', async () => {
  const { els, api } = makePicker({ '/api/admin/subjects': okSubjects, '/api/admin/platform/teacher-directory': { teachers: [] } });
  await api.loadExamAiChoices();
  assert.match(els['#examAiMsg'].textContent, /مفيش مدرسين في دليل المدرسين/);
});

test('opening the exams section asks the pickers again', () => {
  assert.match(admin, /if\(key==='exams'\)\{ loadExamAiChoices\(\); return loadExams\(\); \}/);
});

test('a dropped connection is Arabic too, not the browser word', () => {
  assert.match(admin, /const offline=new Error\('تعذر الاتصال بالخادم\. اتأكد من الإنترنت وجرّب تاني\.'\); offline\.status=0;/);
  const apiBody = admin.slice(admin.indexOf('async function api(path, opts={}){'), admin.indexOf('function closeSidebar()'));
  assert.doesNotMatch(apiBody, /\n    throw e;/, 'the raw fetch failure is no longer rethrown');
});
