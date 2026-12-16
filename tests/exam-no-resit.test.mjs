// Ziad's rule: once a student hands the paper in, that exam is closed to them for good, whatever
// the attempt limit says and whichever route asks. Driven through the real worker on real SQLite.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const source = fs.readFileSync(new URL('../worker.js', import.meta.url), 'utf8');
const worker = (await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`)).default;

function d1(db) {
  const norm = (a) => a.map((v) => (v === undefined ? null : typeof v === 'boolean' ? Number(v) : v));
  const prepare = (sql) => {
    const st = { sql, args: [], bind(...a) { st.args = norm(a); return st; },
      async first() { return db.prepare(sql).get(...st.args) ?? null; },
      async all() { return { results: db.prepare(sql).all(...st.args) }; },
      async run() { const r = db.prepare(sql).run(...st.args); return { meta: { last_row_id: Number(r.lastInsertRowid), changes: Number(r.changes) } }; } };
    return st;
  };
  return { prepare, batch: async (list) => { const out = []; for (const s of list) out.push(await s.run()); return out; }, exec: async (s) => db.exec(s) };
}
const hash = async (t) => Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t))).toString('base64url');

const db = new DatabaseSync(':memory:');
db.exec(fs.readFileSync(new URL('../migrations/003_preview_legacy_core.sql', import.meta.url), 'utf8'));
const env = { DB: d1(db), ALLOWED_ORIGINS: 'https://academy.example' };
const ctx = { waitUntil() {} };
const call = (token, method, path, body) => worker.fetch(new Request('https://academy.example' + path, {
  method,
  headers: { Authorization: 'Bearer ' + token, Origin: 'https://academy.example', 'Content-Type': 'application/json' },
  body: body ? JSON.stringify(body) : undefined,
}), env, ctx);

await call('bogus', 'GET', '/api/student/platform/me');

db.exec(`INSERT INTO students(id,name,phone,grade) VALUES (1,'طالب','01000000000','الصف الأول الثانوي')`);
db.exec(`CREATE TABLE IF NOT EXISTS account_devices (
  id INTEGER PRIMARY KEY AUTOINCREMENT, account_type TEXT NOT NULL, account_id INTEGER NOT NULL,
  device_token_hash TEXT NOT NULL, device_name TEXT NOT NULL DEFAULT 'جهاز', status TEXT NOT NULL DEFAULT 'pending',
  previous_device_id INTEGER, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, reviewed_at TEXT, reviewed_by INTEGER,
  UNIQUE(account_type, account_id, device_token_hash))`);
db.prepare(`INSERT INTO account_devices(account_type,account_id,device_token_hash,status) VALUES ('student',1,'dev1','approved')`).run();
db.prepare(`INSERT INTO student_sessions(student_id,token_hash,device_token_hash,expires_at) VALUES (1,?,'dev1',datetime('now','+1 day'))`).run(await hash('S1'));
db.exec(`CREATE TABLE IF NOT EXISTS admin_users(id INTEGER PRIMARY KEY AUTOINCREMENT,username TEXT,password_hash TEXT,role TEXT,display_name TEXT)`);
db.exec(`INSERT INTO admin_users(id,username,password_hash,role,display_name) VALUES (5,'teach','x','teacher','مدرس الفلسفة')`);
db.exec(`CREATE TABLE IF NOT EXISTS academy_teacher_profiles(id INTEGER PRIMARY KEY AUTOINCREMENT,display_name TEXT NOT NULL,subject TEXT NOT NULL DEFAULT '',grade TEXT NOT NULL DEFAULT '',bio TEXT NOT NULL DEFAULT '',photo_url TEXT,contact_url TEXT,is_active INTEGER NOT NULL DEFAULT 1,sort_order INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL DEFAULT (datetime('now')),teacher_admin_id INTEGER)`);
db.exec(`INSERT INTO academy_teacher_profiles(id,display_name,subject,grade,teacher_admin_id) VALUES (9,'مدرس الفلسفة','الفلسفة والمنطق','الصف الأول الثانوي',5)`);
db.exec(`CREATE TABLE IF NOT EXISTS student_teacher_requests(id INTEGER PRIMARY KEY AUTOINCREMENT,student_id INTEGER NOT NULL,teacher_profile_id INTEGER NOT NULL,status TEXT NOT NULL DEFAULT 'pending',requested_at TEXT NOT NULL DEFAULT (datetime('now')),reviewed_by INTEGER,reviewed_at TEXT,review_note TEXT,UNIQUE(student_id,teacher_profile_id))`);
db.exec(`INSERT INTO student_teacher_requests(student_id,teacher_profile_id,status) VALUES (1,9,'approved')`);
db.exec(`CREATE TABLE IF NOT EXISTS exams(id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT,description TEXT,subject_id INTEGER,grade TEXT,status TEXT,duration_minutes INTEGER,attempts_allowed INTEGER DEFAULT 1,starts_at TEXT,ends_at TEXT,shuffle_questions INTEGER DEFAULT 0,show_results INTEGER DEFAULT 1,created_by TEXT,owner_teacher_profile_id INTEGER,created_at TEXT DEFAULT (datetime('now')))`);
db.exec(`INSERT INTO exams(id,title,grade,status,attempts_allowed,created_by,owner_teacher_profile_id) VALUES (50,'امتحان','الصف الأول الثانوي','published',3,'teach',9)`);
db.exec(`CREATE TABLE IF NOT EXISTS exam_questions(id INTEGER PRIMARY KEY AUTOINCREMENT,exam_id INTEGER,type TEXT,question_text TEXT,options_json TEXT,correct_answer_json TEXT,points REAL,order_index INTEGER,explanation TEXT)`);
db.exec(`INSERT INTO exam_questions(exam_id,type,question_text,options_json,correct_answer_json,points,order_index) VALUES (50,'mcq','سؤال ١','["أ","ب"]','"أ"',1,0),(50,'essay','سؤال ٢','[]','null',2,1)`);
db.exec(`CREATE TABLE IF NOT EXISTS exam_attempts(id INTEGER PRIMARY KEY AUTOINCREMENT,exam_id INTEGER NOT NULL,student_id INTEGER NOT NULL,started_at TEXT NOT NULL DEFAULT (datetime('now')),submitted_at TEXT,score REAL,max_score REAL,status TEXT NOT NULL DEFAULT 'in_progress',answers_json TEXT,question_order_json TEXT,feedback_json TEXT,graded_by TEXT,graded_at TEXT)`);

const attemptCount = () => db.prepare('SELECT COUNT(*) AS c FROM exam_attempts WHERE exam_id=50').get().c;

test('a student sits the exam once, submits, and can never sit it again', async () => {
  const start = await call('S1', 'POST', '/api/student/platform/exams/50/start');
  assert.equal(start.status, 200, 'first start is allowed');
  const started = await start.json();
  const attemptId = started.attempt_id;
  assert.ok(attemptId > 0);
  assert.equal(attemptCount(), 1);

  const answers = {};
  for (const q of started.questions) answers[q.id] = q.type === 'mcq' ? (q.options || [])[0] : 'إجابة';
  const submit = await call('S1', 'POST', `/api/student/platform/exam-attempts/${attemptId}/submit`, { answers });
  assert.equal(submit.status, 200, 'the first submission lands');

  const again = await call('S1', 'POST', '/api/student/platform/exams/50/start');
  assert.equal(again.status, 409, 'the attempt limit was 3, and it still refuses');
  assert.match((await again.json()).error, /ما ينفعش تعيد الامتحان بعد ما سلّمته/);

  const resubmit = await call('S1', 'POST', `/api/student/platform/exam-attempts/${attemptId}/submit`, { answers });
  assert.notEqual(resubmit.status, 200, 'a second submission of the same attempt is refused');
  assert.match((await resubmit.json()).error, /ما ينفعش تسلّم الامتحان تاني/);

  assert.equal(attemptCount(), 1, 'no second attempt row was created');
});

test('the student exam list marks the handed-in exam as closed', async () => {
  const res = await call('S1', 'GET', '/api/student/platform/exams');
  assert.equal(res.status, 200);
  const body = await res.json();
  const exam = (body.exams || []).find((e) => Number(e.id) === 50);
  assert.ok(exam, 'the exam is still listed, so the student can read their result');
  assert.equal(exam.locked, true, 'and it is marked as handed in');
});

// --- retake requests: the controlled exception -------------------------------------------
db.exec(`INSERT INTO admin_users(id,username,password_hash,role,display_name) VALUES (1,'adm','x','super_admin','المدير')`);
db.exec(`CREATE TABLE IF NOT EXISTS admin_sessions(id INTEGER PRIMARY KEY AUTOINCREMENT,admin_id INTEGER NOT NULL,token_hash TEXT NOT NULL,expires_at TEXT NOT NULL,device_token_hash TEXT,created_at TEXT NOT NULL DEFAULT (datetime('now')))`);
db.prepare("INSERT INTO admin_sessions(admin_id,token_hash,expires_at,device_token_hash) VALUES (1,?,datetime('now','+1 day'),NULL)").run(await hash('ADM'));

const examRow = async () => {
  const res = await call('S1', 'GET', '/api/student/platform/exams');
  const body = await res.json();
  return (body.exams || []).find((e) => Number(e.id) === 50);
};

test('a request alone does not open the exam', async () => {
  const before = await examRow();
  assert.equal(before.locked, true);
  assert.equal(before.can_request_retake, true, 'a submitted exam offers the retake request');
  const ask = await call('S1', 'POST', '/api/student/platform/exams/50/retake-request', { reason: 'محتاج أحسن درجتي' });
  assert.equal(ask.status, 201);
  const asked = await ask.json();
  assert.equal(asked.status, 'pending');
  assert.match(asked.message, /طلبك مستني موافقة/);
  const start = await call('S1', 'POST', '/api/student/platform/exams/50/start');
  assert.equal(start.status, 409, 'pending is not permission');
  const after = await examRow();
  assert.equal(after.retake_request && after.retake_request.status, 'pending');
  assert.equal(after.can_request_retake, false, 'one pending request per exam, no stacking');
  const second = await call('S1', 'POST', '/api/student/platform/exams/50/retake-request', {});
  assert.equal(second.status, 200, 'asking again returns the same pending request instead of stacking');
  assert.equal((await second.json()).status, 'pending');
});

test('only an admin or the owning teacher can answer the request', async () => {
  const list = await call('ADM', 'GET', '/api/admin/platform/exam-retake-requests');
  assert.equal(list.status, 200);
  const pending = (await list.json()).requests || [];
  assert.equal(pending.length, 1);
  const requestId = pending[0].id;
  const bad = await call('S1', 'POST', `/api/admin/platform/exam-retake-requests/${requestId}/review`, { decision: 'approved' });
  assert.ok([401,403].includes(bad.status), 'a student cannot approve their own request: ' + bad.status);
});

test('approval opens exactly one more attempt, and a decline leaves it closed', async () => {
  const list = await call('ADM', 'GET', '/api/admin/platform/exam-retake-requests');
  const requestId = ((await list.json()).requests || [])[0].id;
  const approve = await call('ADM', 'POST', `/api/admin/platform/exam-retake-requests/${requestId}/review`, { decision: 'approved' });
  assert.equal(approve.status, 200);
  const attemptsBefore = attemptCount();
  const start = await call('S1', 'POST', '/api/student/platform/exams/50/start');
  assert.equal(start.status, 200, 'the approved request opens the exam once');
  assert.equal(attemptCount(), attemptsBefore + 1);
  const started = await start.json();
  const answers = {};
  for (const q of started.questions) answers[q.id] = q.type === 'mcq' ? (q.options || [])[0] : 'إجابة تانية';
  await call('S1', 'POST', `/api/student/platform/exam-attempts/${started.attempt_id}/submit`, { answers });
  const again = await call('S1', 'POST', '/api/student/platform/exams/50/start');
  assert.equal(again.status, 409, 'the approval is spent, not a standing pass');

  const ask = await call('S1', 'POST', '/api/student/platform/exams/50/retake-request', { reason: 'مرة كمان' });
  const requestId2 = (await ask.json()).id;
  const decline = await call('ADM', 'POST', `/api/admin/platform/exam-retake-requests/${requestId2}/review`, { decision: 'declined', note: 'المحاولتين كفاية' });
  assert.equal(decline.status, 200);
  const closed = await call('S1', 'POST', '/api/student/platform/exams/50/start');
  assert.equal(closed.status, 409, 'a declined request keeps the exam closed');
  const view = await examRow();
  assert.equal(view.retake_request && view.retake_request.status, 'declined');
  assert.match(String(view.retake_request.note || ''), /المحاولتين كفاية/, 'the student sees the answer');
});
