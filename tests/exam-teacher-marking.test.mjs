// A teacher marks the essays of the exam they wrote. Another teacher's exam stays closed, and the
// student sees each essay's mark next to the note once the paper is graded.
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
db.exec(`CREATE TABLE IF NOT EXISTS admin_sessions(id INTEGER PRIMARY KEY AUTOINCREMENT,admin_id INTEGER,token_hash TEXT,expires_at TEXT,device_token_hash TEXT)`);
for (const [id, name] of [[5, 'teach'], [6, 'other']]) {
  db.prepare(`INSERT INTO admin_users(id,username,password_hash,role,display_name) VALUES (?,?,'x','teacher',?)`).run(id, name, name);
  db.prepare(`INSERT INTO admin_sessions(admin_id,token_hash,expires_at,device_token_hash) VALUES (?,?,datetime('now','+1 day'),?)`).run(id, await hash('T' + id), 'dev' + id);
  db.prepare(`INSERT INTO account_devices(account_type,account_id,device_token_hash,status) VALUES ('teacher',?,?,'approved')`).run(id, 'dev' + id);
}
db.exec(`CREATE TABLE IF NOT EXISTS academy_teacher_profiles(id INTEGER PRIMARY KEY AUTOINCREMENT,display_name TEXT NOT NULL,subject TEXT NOT NULL DEFAULT '',grade TEXT NOT NULL DEFAULT '',bio TEXT NOT NULL DEFAULT '',phone TEXT NOT NULL DEFAULT '',photo_url TEXT,teacher_admin_id INTEGER)`);
db.exec(`INSERT INTO academy_teacher_profiles(id,display_name,subject,grade,teacher_admin_id) VALUES (9,'مدرس الفلسفة','الفلسفة والمنطق','الصف الأول الثانوي',5)`);
db.exec(`CREATE TABLE IF NOT EXISTS student_teacher_requests(id INTEGER PRIMARY KEY AUTOINCREMENT,student_id INTEGER NOT NULL,teacher_profile_id INTEGER NOT NULL,status TEXT NOT NULL DEFAULT 'pending',requested_at TEXT NOT NULL DEFAULT (datetime('now')))`);
db.exec(`INSERT INTO student_teacher_requests(student_id,teacher_profile_id,status) VALUES (1,9,'approved')`);
db.exec(`CREATE TABLE IF NOT EXISTS exams(id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT,description TEXT,subject_id INTEGER,grade TEXT,status TEXT,duration_minutes INTEGER,attempts_allowed INTEGER DEFAULT 1,starts_at TEXT,ends_at TEXT,shuffle_questions INTEGER DEFAULT 1,show_results INTEGER DEFAULT 1,created_by TEXT,owner_teacher_profile_id INTEGER,created_at TEXT DEFAULT (datetime('now')))`);
db.exec(`INSERT INTO exams(id,title,grade,status,attempts_allowed,created_by,owner_teacher_profile_id) VALUES (50,'امتحان','الصف الأول الثانوي','published',1,'teach',9)`);
db.exec(`CREATE TABLE IF NOT EXISTS exam_questions(id INTEGER PRIMARY KEY AUTOINCREMENT,exam_id INTEGER,type TEXT,question_text TEXT,options_json TEXT,correct_answer_json TEXT,points REAL,order_index INTEGER,explanation TEXT)`);
db.exec(`INSERT INTO exam_questions(exam_id,type,question_text,options_json,correct_answer_json,points,order_index) VALUES (50,'mcq','سؤال ١','["أ","ب"]','"أ"',1,0),(50,'essay','سؤال ٢','[]','null',2,1)`);
db.exec(`CREATE TABLE IF NOT EXISTS exam_attempts(id INTEGER PRIMARY KEY AUTOINCREMENT,exam_id INTEGER NOT NULL,student_id INTEGER NOT NULL,started_at TEXT NOT NULL DEFAULT (datetime('now')),submitted_at TEXT,score REAL,max_score REAL,status TEXT NOT NULL DEFAULT 'in_progress',answers_json TEXT,question_order_json TEXT,feedback_json TEXT,graded_by TEXT,graded_at TEXT)`);

const essayId = () => db.prepare(`SELECT id FROM exam_questions WHERE exam_id=50 AND type='essay'`).get().id;
let attemptId = 0;

test('a student submits, and the objective mark is recorded while the essay waits', async () => {
  const start = await call('S1', 'POST', '/api/student/platform/exams/50/start');
  assert.equal(start.status, 200, JSON.stringify(await start.clone().json()));
  const started = await start.json();
  attemptId = started.attempt_id;
  const answers = {};
  for (const q of started.questions) answers[q.id] = q.type === 'mcq' ? (q.options || [])[0] : 'إجابة مقالية';
  const submit = await call('S1', 'POST', `/api/student/platform/exam-attempts/${attemptId}/submit`, { answers });
  assert.equal(submit.status, 200);
  const row = db.prepare('SELECT status, score, max_score FROM exam_attempts WHERE id=?').get(attemptId);
  assert.equal(row.status, 'submitted');
  assert.equal(row.score, 1, 'the objective question was marked on submit');
  assert.equal(row.max_score, 3);
});

test('another teacher cannot mark the exam they did not write', async () => {
  const res = await call('T6', 'PUT', `/api/admin/platform/exam-attempts/${attemptId}/grade`, { essay_scores: { [essayId()]: 2 } });
  assert.equal(res.status, 403, 'a different teacher is refused');
});

test('the owning teacher marks the essay, the total moves, and the attempt is graded', async () => {
  const res = await call('T5', 'PUT', `/api/admin/platform/exam-attempts/${attemptId}/grade`, { essay_scores: { [essayId()]: 2 }, feedback: { [essayId()]: 'إجابة وافية.' } });
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.score, 3, 'objective mark plus the essay mark');
  const row = db.prepare('SELECT status, score, graded_by FROM exam_attempts WHERE id=?').get(attemptId);
  assert.equal(row.status, 'graded');
  assert.equal(row.score, 3);
  assert.equal(row.graded_by, 'teach');
});

test('the student sees the total and the essay mark with its note', async () => {
  const res = await call('S1', 'GET', `/api/student/platform/exam-attempts/${attemptId}/result`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.status, 'graded');
  assert.equal(body.score, 3);
  assert.equal(body.max_score, 3);
  const essay = (body.feedback || [])[0];
  assert.equal(essay.score, 2, 'the essay mark reaches the student');
  assert.equal(essay.max_points, 2);
  assert.equal(essay.comment, 'إجابة وافية.');
});

test('a graded attempt cannot be marked twice', async () => {
  const res = await call('T5', 'PUT', `/api/admin/platform/exam-attempts/${attemptId}/grade`, { essay_scores: { [essayId()]: 1 } });
  assert.notEqual(res.status, 200);
});
