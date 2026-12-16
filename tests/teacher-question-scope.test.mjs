// Role scoping for the bell and the teacher's own draft questions, driven through the real
// worker against a real SQLite database with synthetic accounts. No production data.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const source = fs.readFileSync(new URL('../worker.js', import.meta.url), 'utf8');
const worker = (await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`)).default;
const withExport = (await import(`data:text/javascript;base64,${Buffer.from(source + '\nexport { broadcastInboxRows };\n').toString('base64')}`));
const { broadcastInboxRows } = withExport;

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
const env = { DB: d1(db) };
const ctx = { waitUntil() {} };
const call = (token, method, path, body) => worker.fetch(new Request('https://academy.example' + path, { method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }), env, ctx);
const json = async (res) => res.json().catch(() => ({}));

await call('bogus', 'GET', '/api/admin/platform/me'); // lets the worker create the platform tables

db.exec(`INSERT INTO admin_users(id,username,password_hash,role) VALUES (1,'adm','x','super_admin'),(2,'ta','x','teacher'),(3,'tb','x','teacher')`);
try { db.exec('ALTER TABLE admin_sessions ADD COLUMN device_token_hash TEXT'); } catch {}
for (const [id, tok] of [[1, 'ADM'], [2, 'TA'], [3, 'TB']]) {
  db.prepare(`INSERT INTO admin_sessions(admin_id,token_hash,expires_at,device_token_hash) VALUES (?,?,datetime('now','+1 day'),?)`).run(id, await hash(tok), id === 1 ? null : 'dev' + id);
  if (id > 1) db.prepare(`INSERT INTO account_devices(account_type,account_id,device_token_hash,status) VALUES ('teacher',?,?,'approved')`).run(id, 'dev' + id);
}

test('a broadcast reaches only the audience it names', async () => {
  const rows = new DatabaseSync(':memory:');
  rows.exec(`CREATE TABLE notifications (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', type TEXT NOT NULL DEFAULT 'general', audience_type TEXT NOT NULL DEFAULT 'all', audience_value TEXT, scheduled_at TEXT, sent_at TEXT, created_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), is_important INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE students (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, grade TEXT, is_active INTEGER DEFAULT 1);
    CREATE TABLE notification_reads (id INTEGER PRIMARY KEY AUTOINCREMENT, notification_id INTEGER NOT NULL, user_type TEXT NOT NULL, user_id INTEGER NOT NULL, read_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE notification_dismissals (id INTEGER PRIMARY KEY AUTOINCREMENT, notification_id INTEGER NOT NULL, user_type TEXT NOT NULL, user_id INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    INSERT INTO students(id,name,grade) VALUES (7,'طالب','الصف الأول الثانوي');
    INSERT INTO notifications(title,audience_type,audience_value) VALUES ('عام','all',NULL),('كل الطلاب','students',NULL),('طالب واحد','student','7'),('صف أول','grade','الصف الأول الثانوي'),('أولياء الأمور','parents',NULL);`);
  const seen = async (type, id, role) => (await broadcastInboxRows({ DB: d1(rows) }, type, id, 50, role)).map((r) => r.title).sort();

  assert.deepEqual(await seen('student', 7), ['صف أول', 'عام', 'كل الطلاب', 'طالب واحد'].sort(), 'a student gets the academy, the whole-students, their grade and their own row');
  assert.deepEqual(await seen('parent', 3), ['أولياء الأمور', 'عام'].sort(), 'a parent gets the academy and parent rows only');
  assert.deepEqual(await seen('admin', 2, 'teacher'), [], 'no broadcast audience is a teacher: «all» is students and parents together');
  assert.equal((await seen('admin', 1, 'super_admin')).length, 5, 'an admin still reads every announcement');
});

test('a teacher edits and deletes questions only on their own draft, before any attempt', async () => {
  db.exec(`INSERT INTO exams(id,title,grade,status,created_by) VALUES
    (1,'مسودة أ','g','draft','ta'),(2,'مسودة ب','g','draft','tb'),
    (3,'مرسلة للمراجعة','g','pending_review','ta'),(4,'بدأها الطلاب','g','draft','ta')`);
  db.exec(`INSERT INTO exam_questions(id,exam_id,type,question_text,options_json,correct_answer_json,points,order_index) VALUES
    (1,1,'mcq','سؤال أ','["أ","ب"]','"أ"',1,0),(2,2,'true_false','سؤال ب','[]','true',1,0),
    (3,3,'essay','سؤال ج','[]','null',2,0),(4,4,'essay','سؤال د','[]','null',2,0)`);
  db.exec(`INSERT INTO exam_attempts(id,exam_id,student_id,status) VALUES (1,4,7,'in_progress')`);

  const edit = (tok, examId, qid, text) => call(tok, 'PUT', `/api/admin/platform/teacher-portal/exams/${examId}/questions/${qid}`, { type: 'mcq', question_text: text, options: ['أ', 'ب'], correct_answer: 'أ', points: 1 });

  let res = await edit('TA', 1, 1, 'سؤال أ بعد التعديل');
  assert.equal(res.status, 200, 'own draft question can be edited');
  assert.equal(db.prepare('SELECT question_text FROM exam_questions WHERE id=1').get().question_text, 'سؤال أ بعد التعديل');

  res = await edit('TA', 2, 2, 'محاولة تعديل اختبار مدرس تاني');
  assert.equal(res.status, 404, "another teacher's exam is not reachable");

  res = await edit('TA', 1, 2, 'سؤال من اختبار تاني');
  assert.equal(res.status, 404, 'a question from another exam is not reachable through this exam');

  res = await edit('TA', 3, 3, 'تعديل بعد الإرسال');
  assert.equal(res.status, 409, 'a draft already sent for review is locked');

  res = await edit('TA', 4, 4, 'تعديل بعد بدء الطلاب');
  assert.equal(res.status, 409, 'an exam a student already started is locked');

  res = await call('ADM', 'PUT', '/api/admin/platform/teacher-portal/exams/1/questions/1', { type: 'mcq', question_text: 'x', options: ['أ', 'ب'], correct_answer: 'أ', points: 1 });
  assert.equal(res.status, 403, 'the teacher portal route stays teacher-only');

  res = await call('TA', 'PUT', '/api/admin/platform/exam-questions/1', { type: 'mcq', question_text: 'x', options: ['أ', 'ب'], correct_answer: 'أ', points: 1 });
  assert.equal(res.status, 403, 'the admin question route still refuses a teacher');

  res = await call('TA', 'DELETE', '/api/admin/platform/teacher-portal/exams/1/questions/1');
  assert.equal(res.status, 200, 'own draft question can be deleted');
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM exam_questions WHERE id=1').get().c, 0);
});

test('an essay question carries no correct answer and is created from the teacher portal', async () => {
  const res = await call('TA', 'POST', '/api/admin/platform/teacher-portal/exams/1/questions', { type: 'essay', question_text: 'اشرح الفرق بين الاستدلال المباشر وغير المباشر', points: 2 });
  assert.equal(res.status, 200, 'an essay question can be added to a draft');
  const row = db.prepare("SELECT type,correct_answer_json FROM exam_questions WHERE question_text LIKE 'اشرح%'").get();
  assert.equal(row.type, 'essay');
  assert.equal(row.correct_answer_json, 'null', 'an essay is stored with no correct answer');
});

test('a teacher reads the submissions of their own exam, and only their own', async () => {
  db.exec(`INSERT OR REPLACE INTO students(id,name,grade) VALUES (7,'طالب','g')`);
  db.exec(`INSERT OR REPLACE INTO exams(id,title,grade,status,created_by) VALUES (11,'امتحان أ','g','published','ta'),(12,'امتحان ب','g','published','tb')`);
  db.exec(`INSERT OR REPLACE INTO exam_attempts(id,exam_id,student_id,status,score,max_score) VALUES (21,11,7,'submitted',3,10),(22,12,7,'submitted',4,10)`);
  const own = await call('TA', 'GET', '/api/admin/platform/exam-attempts?exam_id=11');
  assert.equal(own.status, 200, 'the teacher who wrote the exam sees its submissions');
  const body = await own.json();
  assert.equal((body.attempts || []).length, 1);
  assert.equal((body.attempts || [])[0].student_id, 7, 'with the student attached');
  const other = await call('TA', 'GET', '/api/admin/platform/exam-attempts?exam_id=12');
  assert.equal(other.status, 403, 'another teacher exam stays closed');
  const otherAttempt = await call('TA', 'GET', '/api/admin/platform/exam-attempts/22');
  assert.equal(otherAttempt.status, 403, 'and so does a single attempt of that exam');
});

test('a true/false question is refused by hand, not only by the editor', async () => {
  db.exec(`INSERT OR REPLACE INTO exams(id,title,grade,status,created_by) VALUES (13,'امتحان ج','g','draft','ta')`);
  const bad = await call('TA', 'POST', '/api/admin/platform/teacher-portal/exams/13/questions', { type: 'true_false', question_text: 'الشمس تشرق من الغرب', points: 1 });
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).error, /صح\/خطأ ممنوعة/);
  const good = await call('TA', 'POST', '/api/admin/platform/teacher-portal/exams/13/questions', { type: 'mcq', question_text: 'اختر الإجابة', options: ['أ', 'ب'], correct_answer: 'أ', points: 1 });
  assert.ok([200, 201].includes(good.status), 'the two allowed types still go in: ' + good.status);
});
