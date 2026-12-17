// Ziad's rule: he has the right to delete his own exam, even after students sat it. The owner and an
// admin may delete it, the attempts and their results go with it, and another teacher's exam stays
// untouched. Driven through the real worker on real SQLite.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const source = fs.readFileSync(new URL('../worker.js', import.meta.url), 'utf8');
const worker = (await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`)).default;
const adminHtml = fs.readFileSync(new URL('../admin.html', import.meta.url), 'utf8');
const teacherHtml = fs.readFileSync(new URL('../teacher.html', import.meta.url), 'utf8');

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

db.exec(`INSERT INTO admin_users(id,username,password_hash,role,display_name) VALUES (1,'boss','x','super_admin','زياد'),(5,'teach','x','teacher','مدرس الفلسفة'),(6,'other','x','teacher','مدرس تاني')`);
db.exec(`ALTER TABLE admin_sessions ADD COLUMN device_token_hash TEXT`);
db.exec(`CREATE TABLE IF NOT EXISTS account_devices(id INTEGER PRIMARY KEY AUTOINCREMENT,account_type TEXT NOT NULL,account_id INTEGER NOT NULL,device_token_hash TEXT NOT NULL,device_name TEXT NOT NULL DEFAULT 'جهاز',status TEXT NOT NULL DEFAULT 'pending',previous_device_id INTEGER,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,reviewed_at TEXT,reviewed_by INTEGER,UNIQUE(account_type,account_id,device_token_hash))`);
db.exec(`INSERT INTO account_devices(account_type,account_id,device_token_hash,status) VALUES ('teacher',5,'dev5','approved'),('teacher',6,'dev6','approved')`);
for (const [id, token, device] of [[1, 'ADMIN', null], [5, 'TEACH', 'dev5'], [6, 'OTHER', 'dev6']]) {
  db.prepare("INSERT INTO admin_sessions(admin_id,token_hash,expires_at,device_token_hash) VALUES (?,?,datetime('now','+1 day'),?)").run(id, await hash(token), device);
}
db.exec(`INSERT INTO subjects(id,name,grade) VALUES (1,'الفلسفة والمنطق','الصف الأول الثانوي')`);
db.exec(`INSERT INTO students(id,name,phone,grade) VALUES (34,'Test Student (journey test - delete me)','01000000000','الصف الأول الثانوي')`);
db.exec(`CREATE TABLE IF NOT EXISTS exams(id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT,description TEXT,subject_id INTEGER,grade TEXT,status TEXT,duration_minutes INTEGER,attempts_allowed INTEGER DEFAULT 1,starts_at TEXT,ends_at TEXT,shuffle_questions INTEGER DEFAULT 0,show_results INTEGER DEFAULT 1,created_by TEXT,owner_teacher_profile_id INTEGER,created_at TEXT DEFAULT (datetime('now')))`);
db.exec(`CREATE TABLE IF NOT EXISTS exam_questions(id INTEGER PRIMARY KEY AUTOINCREMENT,exam_id INTEGER,type TEXT,question_text TEXT,options_json TEXT,correct_answer_json TEXT,points REAL,order_index INTEGER,explanation TEXT)`);
db.exec(`CREATE TABLE IF NOT EXISTS exam_attempts(id INTEGER PRIMARY KEY AUTOINCREMENT,exam_id INTEGER NOT NULL,student_id INTEGER NOT NULL,started_at TEXT NOT NULL DEFAULT (datetime('now')),submitted_at TEXT,score REAL,max_score REAL,status TEXT NOT NULL DEFAULT 'in_progress',answers_json TEXT,question_order_json TEXT,feedback_json TEXT,graded_by TEXT,graded_at TEXT)`);
db.exec(`CREATE TABLE IF NOT EXISTS exam_retake_requests(id INTEGER PRIMARY KEY AUTOINCREMENT,exam_id INTEGER NOT NULL,student_id INTEGER NOT NULL,reason TEXT,status TEXT NOT NULL DEFAULT 'pending',requested_at TEXT NOT NULL DEFAULT (datetime('now')),reviewed_by INTEGER,reviewed_role TEXT,reviewed_at TEXT,review_note TEXT,used_attempt_id INTEGER,used_at TEXT)`);

for (const [id, owner] of [[50, 'teach'], [51, 'other']]) {
  db.prepare("INSERT INTO exams(id,title,subject_id,grade,status,created_by) VALUES (?,?,'1','الصف الأول الثانوي','published',?)").run(id, 'اختبار ' + id, owner);
  db.prepare("INSERT INTO exam_questions(exam_id,type,question_text,options_json,correct_answer_json,points,order_index) VALUES (?,'mcq','سؤال','[\"أ\",\"ب\"]','\"أ\"',1,0)").run(id);
  db.prepare("INSERT INTO exam_attempts(exam_id,student_id,status,score,max_score) VALUES (?,34,'graded',13,20)").run(id);
}
db.prepare("INSERT INTO exam_retake_requests(exam_id,student_id,reason,status) VALUES (50,34,'محتاج أحسن','pending')").run();

const countOf = (table, id) => Number(db.prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE exam_id=?`).get(id).c);

test('another teacher cannot delete the exam, and the owner still can', async () => {
  const foreign = await call('OTHER', 'DELETE', '/api/admin/platform/teacher-portal/exams/50');
  assert.equal(foreign.status, 404, 'the row is looked up by created_by, so it is simply not theirs');
  assert.equal(countOf('exam_attempts', 50), 1, 'nothing was touched');

  const own = await call('TEACH', 'DELETE', '/api/admin/platform/teacher-portal/exams/50');
  assert.equal(own.status, 200, 'the owner deletes their own published exam with an attempt on it');
  const body = await own.json();
  assert.equal(body.deleted_attempts, 1, 'the panel is told how many attempts went with it');
  assert.equal(countOf('exam_attempts', 50), 0, 'the attempt and its result are gone');
  assert.equal(countOf('exam_questions', 50), 0, 'the questions are gone');
  assert.equal(countOf('exam_retake_requests', 50), 0, 'the retake request is gone');
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS c FROM exams WHERE id=50').get().c), 0, 'the exam is gone');
});

test('an admin deletes an exam that has attempts, and the count comes back', async () => {
  const res = await call('ADMIN', 'DELETE', '/api/admin/platform/exams/51');
  assert.equal(res.status, 200);
  assert.equal((await res.json()).deleted_attempts, 1);
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS c FROM exams WHERE id=51').get().c), 0);
  assert.equal(countOf('exam_attempts', 51), 0);
});

test('a teacher account cannot use the admin delete route', async () => {
  const res = await call('TEACH', 'DELETE', '/api/admin/platform/exams/51');
  assert.equal(res.status, 403);
});

test('the confirmation names the attempts in Arabic and asks twice', () => {
  assert.match(adminHtml, /window\.__delExam=async\(id,attempts\)=>\{/);
  assert.match(adminHtml, /هيتحذف الاختبار'\+attemptsPhrase\(attempts\)\+'، مفيش رجوع\./);
  assert.match(adminHtml, /if\(!confirm\(sentence\)\)return;\s*\n\s*if\(!confirm\('أكد تاني: '\+sentence\)\)return;/);
  assert.match(adminHtml, /__delExam\(\$\{e\.id\},\$\{Number\(e\.attempts_count\|\|0\)\}\)/);
  assert.match(teacherHtml, /data-act="del" data-id="'\+Number\(x\.id\)\+'" data-attempts="/);
  assert.match(teacherHtml, /if\(!confirm\(sentence\)\)return;if\(!confirm\('أكد تاني: '\+sentence\)\)return;/);
});

test('the wording counts in Arabic, singular and plural', () => {
  const helpers = adminHtml.slice(adminHtml.indexOf('const arDigits='), adminHtml.indexOf('window.__delExam='));
  const phrase = new Function(`${helpers}; return attemptsPhrase;`)();
  assert.equal(phrase(0), '');
  assert.equal(phrase(1), ' ومحاولة واحدة ونتايجها');
  assert.equal(phrase(2), ' ومحاولتين ونتايجهم');
  assert.equal(phrase(3), ' و٣ محاولات ونتايجها');
  assert.equal(phrase(12), ' و١٢ محاولة ونتايجها');
});

test('the old refusal is gone from both delete routes', () => {
  assert.doesNotMatch(source, /لا يمكن حذف اختبار له محاولات طلاب/);
  assert.doesNotMatch(source, /تقدر تحذف المسودات فقط/);
  assert.match(source, /async function deleteExamCascade\(env, examId\)\{/);
  assert.match(source, /DELETE FROM exam_attempts WHERE exam_id=\?/);
});
