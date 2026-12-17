// Moving a student between grades is a request the academy answers, not a switch the student
// flips: the student asks, nothing on their record moves until an admin approves, and the
// answer is kept so the same ask is never silently repeated.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';

const worker = fs.readFileSync(new URL('../worker.js', import.meta.url), 'utf8');
const student = fs.readFileSync(new URL('../student.html', import.meta.url), 'utf8');
const admin = fs.readFileSync(new URL('../admin.html', import.meta.url), 'utf8');
const teachers = fs.readFileSync(new URL('../teachers.html', import.meta.url), 'utf8');

test('the ask is a row with an answer, not an immediate change', () => {
  assert.match(worker, /CREATE TABLE IF NOT EXISTS student_grade_requests/);
  assert.match(worker, /status TEXT NOT NULL DEFAULT 'pending' CHECK\(status IN \('pending','approved','declined'\)\)/);
  assert.match(worker, /if \(method==='POST' && path==='\/api\/student\/platform\/grade-request'\)/);
  assert.match(worker, /VALUES\(\?,\?,\?,'pending'\)/);
  // The student route never writes the grade: only the approval does.
  const ask = worker.slice(worker.indexOf("path==='/api/student/platform/grade-request'"), worker.indexOf("path==='/api/student/platform/subjects/order'"));
  assert.doesNotMatch(ask, /UPDATE students SET grade/, 'asking must not move the student');
});

test('approval is the only place a move writes the grade, and it keeps the old record', () => {
  assert.match(worker, /async function approveGradeRequest\(env, request, admin, requestId, ctx\)/);
  assert.match(worker, /UPDATE students SET grade=\? WHERE id=\?/);
  assert.match(worker, /UPDATE student_grade_requests SET status='approved'/);
  const approve = worker.slice(worker.indexOf('async function approveGradeRequest'), worker.indexOf('async function requireAdminRole'));
  assert.doesNotMatch(approve, /DELETE FROM student_subjects/, 'old enrolments stay: a past attempt keeps its teacher and grade');
  assert.doesNotMatch(approve, /DELETE FROM exam_attempts/, 'past attempts are never touched');
  assert.doesNotMatch(approve, /UPDATE exam_attempts/, 'nor re-pointed');
  assert.match(approve, /NOT EXISTS \(SELECT 1 FROM student_subjects ss/, 'the new grade is added without duplicating rows');
});

test('a decline keeps the student where they are and records the answer', () => {
  assert.match(worker, /UPDATE student_grade_requests SET status='declined'/);
  assert.match(worker, /review_note=\?/);
  assert.match(worker, /action:'student.grade.declined'/);
  assert.match(worker, /طلب نقل الصف لم تتم الموافقة عليه/);
});

test('only grades the academy offers can be asked for, and one ask at a time', () => {
  assert.match(worker, /async function gradeOptionsForStudent\(env, studentId\)/);
  assert.match(worker, /FROM subjects WHERE TRIM\(COALESCE\(grade,''\)\)<>'' AND id NOT IN \(SELECT subject_id FROM archived_subjects\)/);
  assert.match(worker, /error:'الصف ده مش متاح في الأكاديمية\. اختار صف من القايمة\.'/);
  assert.match(worker, /if \(!data\.can_request\) return reply\(request, env, \{ success:false, error:'عندك طلب نقل بانتظار موافقة الإدارة/, 'a second pending ask is refused');
});

test("what the student sees follows the grade they are on", () => {
  assert.match(worker, /AND \$\{arabicNormSql\('sub\.grade'\)\} = \$\{arabicNormSql\('\(SELECT grade FROM students WHERE id = \?\)'\)\}/, 'the subject list is scoped to the current grade');
  assert.match(worker, /JOIN subjects subj ON subj\.id = m\.subject_id/, 'materials are scoped through their subject grade');
  assert.match(worker, /const teachers=studentGrade\?allTeachers\.filter/, 'the teacher list follows the grade');
  assert.match(worker, /grade_note:gradeNote/, 'an empty teacher list explains itself');
  assert.match(teachers, /gradeNote\?esc\(gradeNote\)/, 'the teacher page shows that sentence');
});

test('a grade with no teacher is said in Arabic, never an empty screen', () => {
  assert.match(worker, /bucket\.empty_note = teachers\.length \? null : 'الصف ده فيه مواد، بس مفيش مدرس معتمد عليه لسه\.'/);
  assert.match(student, /الاختبارات هتظهر أول ما مدرس يعتمد على الصف ده/);
});

test('the student panel shows the waiting state instead of a silent change', () => {
  assert.match(student, /id="gradeRequestBox"/);
  assert.match(student, /api\('\/api\/student\/platform\/grade-request'\)/);
  assert.match(student, /بانتظار موافقة الأكاديمية/, 'the pending sentence is on the page');
  assert.match(student, /grades\.filter\(g=>!g\.current\)/, 'the current grade is not offered back');
});

test('the admin panel lists the asks and answers them', () => {
  assert.match(admin, /id="sec-grade-requests"/);
  assert.match(admin, /'grade-requests':'students'/);
  assert.match(admin, /api\/admin\/platform\/grade-requests\?status=/);
  assert.match(admin, /grade-requests\/'\+Number\(id\)\+'\/'\+decision/);
  assert.match(worker, /gradeRequestReview = path\.match\(\/\^\\\/api\\\/admin\\\/platform\\\/grade-requests/);
  // An answered row has to say where he came from and who answered: the live-grade column already
  // shows the new grade, so without these two the history read the same grade twice.
  assert.match(admin, /<th>من صف<\/th>/, 'the table names the grade he came from');
  assert.match(admin, /<th>بواسطة<\/th>/, 'and the admin who answered');
  assert.match(admin, /esc\(r\.from_grade\|\|'-'\)/, 'the from-grade is the recorded one, not the live grade');
  assert.match(admin, /esc\(r\.reviewed_by_name\|\|'-'\)/, 'the approving admin is named in the row');
  assert.match(worker, /LEFT JOIN admin_users a ON a\.id=r\.reviewed_by/, 'the reviewer is joined from the recorded id');
  assert.match(worker, /reviewed_by_name:\s*clean\(/, 'and travels with the row');
  assert.match(admin, /colspan="8"/, 'the loading, empty and error rows span the wider table');
  assert.match(admin, /window\.loadGradeRequests = loadGradeRequests;/, 'the refresh buttons reach the loaders from the page scope');
  assert.match(admin, /window\.loadPendingAccounts = loadPendingAccounts;/);
  assert.match(admin, /window\.loadPasswordResetRequests = loadPasswordResetRequests;/);
  assert.match(admin, /window\.loadParentApplications = loadParentApplications;/);
});

test('no student-facing list reads enrolments without the current grade', () => {
  const gradeCondition = /arabicNormSql\('(sub|subj)\.grade'\)\}\s*=\s*\$\{arabicNormSql\('\(SELECT grade FROM students WHERE id = \?\)'\)\}/;
  const anchors = {
    'the progress list': 'if (method === "GET" && path === "/api/student/progress") {',
    'the favorites list': 'if (method === "GET" && path === "/api/student/favorites") {',
    'the subject order check': "path==='/api/student/platform/subjects/order'",
    "the parent's view of the child's subjects": 'parent\\/children\\/\\d+\\/overview'
  };
  for (const [label, anchor] of Object.entries(anchors)) {
    const from = worker.indexOf(anchor);
    assert.ok(from > 0, label + ' was found');
    assert.match(worker.slice(from, from + 1600), gradeCondition, label + ' is scoped to the current grade');
  }
});

test('the subjects card counts registered subjects, matching its own label', () => {
  assert.match(student, /totalStudentSubjects=subjects\.length/);
  assert.match(student, /set\('statSubjects', String\(totalStudentSubjects\|\|0\)\)/, 'the card counts subjects');
  assert.doesNotMatch(student, /set\('statSubjects', String\(total\|\|0\)\)/, 'not uploaded materials');
});

// The panel has to render the recorded history, not just carry it: an approved row keeps the grade
// he came from and names the admin who answered, while «صفه الحالي» still reads the live grade.
test('the requests table renders the from-grade and the admin who answered', async () => {
  const html = fs.readFileSync(new URL('../admin.html', import.meta.url), 'utf8');
  const rows = [
    { id: 7, student_id: 12, student_name: 'حساب اختبار طالب', current_grade: 'الصف الثاني الثانوي', from_grade: 'الصف الأول الثانوي', to_grade: 'الصف الثاني الثانوي', status: 'approved', requested_at: '2026-12-16 15:12:00', reviewed_at: '2026-12-16 15:12:00', review_note: null, reviewed_by_name: 'زياد محسن' },
    { id: 8, student_id: 13, student_name: 'طالب تاني', current_grade: 'الصف الأول الثانوي', from_grade: 'الصف الأول الثانوي', to_grade: 'الصف الثاني الثانوي', status: 'pending', requested_at: '2026-12-17 09:00:00', reviewed_at: null, review_note: null, reviewed_by_name: '' },
  ];
  const respond = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });
  const dom = new JSDOM(html, {
    runScripts: 'dangerously', url: 'https://academy.example/admin.html', pretendToBeVisual: true,
    beforeParse(window) {
      window.localStorage.setItem('zm_admin_token', 'T');
      window.matchMedia = window.matchMedia || (() => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
      window.fetch = async (url) => {
        const path = String(url);
        if (path.includes('/api/admin/platform/grade-requests')) return respond({ success: true, requests: rows, pending_count: 1 });
        return respond({ success: false, error: 'not stubbed' });
      };
    },
  });
  const { window } = dom;
  try {
  await new Promise((r) => setTimeout(r, 900));
  const doc = window.document;
  const heads = [...doc.querySelectorAll('#sec-grade-requests thead th')].map((th) => th.textContent.trim());
  assert.deepEqual(heads, ['الطالب', 'صفه الحالي', 'من صف', 'الصف المطلوب', 'تاريخ الطلب', 'الحالة', 'بواسطة', 'الإجراء']);
  const allBtn = [...doc.querySelectorAll('#sec-grade-requests button')].find((b) => b.textContent.trim() === 'كل الطلبات');
  assert.ok(allBtn, 'the «كل الطلبات» button exists');
  assert.equal(typeof window.loadGradeRequests, 'function', 'the inline handler can resolve the loader');
  allBtn.click();
  await new Promise((r) => setTimeout(r, 1500));
  const table = [...doc.querySelectorAll('#gradeRequestsTbody tr')].map((tr) => [...tr.children].map((td) => td.textContent.trim()));
  assert.equal(table.length, 2, 'both rows render: ' + JSON.stringify(table));
  assert.deepEqual(table[0].slice(1, 4), ['الصف الثاني الثانوي', 'الصف الأول الثانوي', 'الصف الثاني الثانوي'], 'an approved row keeps صفه الحالي, and shows the grade he came from next to the requested one');
  assert.equal(table[0][6], 'زياد محسن', 'the admin who approved is named');
  assert.equal(table[1][2], 'الصف الأول الثانوي', 'a pending row shows the grade he is on as the from-grade');
  assert.equal(table[1][6], '-', 'a pending row has no reviewer yet');
  } finally { window.close(); }
});
