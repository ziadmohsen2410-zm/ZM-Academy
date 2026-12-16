// A schema ensure that fails must never take the route down with it: the route still answers, and it
// says in Arabic that it could not load that part, instead of pretending everything is normal.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const source = fs.readFileSync(new URL('../worker.js', import.meta.url), 'utf8');
const worker = (await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`)).default;

let failOn = null;
function d1(db) {
  const norm = (a) => a.map((v) => (v === undefined ? null : typeof v === 'boolean' ? Number(v) : v));
  const prepare = (sql) => {
    if (failOn && sql.includes(failOn)) {
      const st = { sql, bind() { return st; },
        async first() { throw new Error('database is locked'); },
        async all() { throw new Error('database is locked'); },
        async run() { throw new Error('database is locked'); } };
      return st;
    }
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
db.exec(`CREATE TABLE IF NOT EXISTS account_devices (id INTEGER PRIMARY KEY AUTOINCREMENT, account_type TEXT NOT NULL, account_id INTEGER NOT NULL, device_token_hash TEXT NOT NULL, device_name TEXT NOT NULL DEFAULT 'جهاز', status TEXT NOT NULL DEFAULT 'pending', previous_device_id INTEGER, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, reviewed_at TEXT, reviewed_by INTEGER, UNIQUE(account_type, account_id, device_token_hash))`);
db.prepare(`INSERT INTO account_devices(account_type,account_id,device_token_hash,status) VALUES ('student',1,'dev1','approved')`).run();
db.prepare(`INSERT INTO student_sessions(student_id,token_hash,device_token_hash,expires_at) VALUES (1,?,'dev1',datetime('now','+1 day'))`).run(await hash('S1'));
db.exec(`CREATE TABLE IF NOT EXISTS admin_users(id INTEGER PRIMARY KEY AUTOINCREMENT,username TEXT,password_hash TEXT,role TEXT,display_name TEXT)`);
db.exec(`INSERT INTO admin_users(id,username,password_hash,role,display_name) VALUES (1,'adm','x','super_admin','المدير'),(5,'teach','x','teacher','مدرس')`);
db.exec(`CREATE TABLE IF NOT EXISTS admin_sessions(id INTEGER PRIMARY KEY AUTOINCREMENT,admin_id INTEGER NOT NULL,token_hash TEXT NOT NULL,expires_at TEXT NOT NULL,device_token_hash TEXT,created_at TEXT NOT NULL DEFAULT (datetime('now')))`);
db.prepare("INSERT INTO admin_sessions(admin_id,token_hash,expires_at,device_token_hash) VALUES (1,?,datetime('now','+1 day'),NULL)").run(await hash('ADM'));
db.prepare("INSERT INTO admin_sessions(admin_id,token_hash,expires_at,device_token_hash) VALUES (5,?,datetime('now','+1 day'),'devT')").run(await hash('T1'));
db.prepare(`INSERT INTO account_devices(account_type,account_id,device_token_hash,status) VALUES ('teacher',5,'devT','approved')`).run();
db.exec(`CREATE TABLE IF NOT EXISTS academy_teacher_profiles(id INTEGER PRIMARY KEY AUTOINCREMENT,display_name TEXT NOT NULL,subject TEXT NOT NULL DEFAULT '',grade TEXT NOT NULL DEFAULT '',bio TEXT NOT NULL DEFAULT '',photo_url TEXT,contact_url TEXT,is_active INTEGER NOT NULL DEFAULT 1,sort_order INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL DEFAULT (datetime('now')),teacher_admin_id INTEGER)`);
db.exec(`INSERT INTO academy_teacher_profiles(id,display_name,subject,grade,teacher_admin_id) VALUES (9,'مدرس','الفلسفة والمنطق','الصف الأول الثانوي',5)`);
db.exec(`CREATE TABLE IF NOT EXISTS student_teacher_requests(id INTEGER PRIMARY KEY AUTOINCREMENT,student_id INTEGER NOT NULL,teacher_profile_id INTEGER NOT NULL,status TEXT NOT NULL DEFAULT 'pending',requested_at TEXT NOT NULL DEFAULT (datetime('now')),reviewed_by INTEGER,reviewed_at TEXT,review_note TEXT,UNIQUE(student_id,teacher_profile_id))`);
db.exec(`INSERT INTO student_teacher_requests(student_id,teacher_profile_id,status) VALUES (1,9,'approved')`);
db.exec(`CREATE TABLE IF NOT EXISTS exams(id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT,description TEXT,subject_id INTEGER,grade TEXT,status TEXT,duration_minutes INTEGER,attempts_allowed INTEGER DEFAULT 1,starts_at TEXT,ends_at TEXT,shuffle_questions INTEGER DEFAULT 0,show_results INTEGER DEFAULT 1,created_by TEXT,owner_teacher_profile_id INTEGER,created_at TEXT DEFAULT (datetime('now')))`);
db.exec(`INSERT INTO exams(id,title,grade,status,attempts_allowed,created_by,owner_teacher_profile_id) VALUES (50,'امتحان','الصف الأول الثانوي','published',1,'teach',9)`);
db.exec(`CREATE TABLE IF NOT EXISTS exam_questions(id INTEGER PRIMARY KEY AUTOINCREMENT,exam_id INTEGER,type TEXT,question_text TEXT,options_json TEXT,correct_answer_json TEXT,points REAL,order_index INTEGER,explanation TEXT)`);
db.exec(`INSERT INTO exam_questions(exam_id,type,question_text,options_json,correct_answer_json,points,order_index) VALUES (50,'mcq','سؤال','["أ","ب"]','"أ"',1,0)`);
db.exec(`CREATE TABLE IF NOT EXISTS exam_attempts(id INTEGER PRIMARY KEY AUTOINCREMENT,exam_id INTEGER NOT NULL,student_id INTEGER NOT NULL,started_at TEXT NOT NULL DEFAULT (datetime('now')),submitted_at TEXT,score REAL,max_score REAL,status TEXT NOT NULL DEFAULT 'in_progress',answers_json TEXT,question_order_json TEXT,feedback_json TEXT,graded_by TEXT,graded_at TEXT)`);

test.after(() => { failOn = null; });

test('a failing retake ensure still answers the student exam list, and says so', async () => {
  failOn = 'CREATE TABLE IF NOT EXISTS exam_retake_requests';
  const res = await call('S1', 'GET', '/api/student/platform/exams');
  assert.equal(res.status, 200, 'the route answers');
  const body = await res.json();
  assert.equal((body.exams || []).length, 1, 'the exams themselves are still listed');
  assert.match(String(body.retake_note || ''), /مقدرتش أقرأ طلبات الإعادة/, 'and the page is told the retake part could not load');
  failOn = null;
});

test('a failing retake ensure answers the admin list with the Arabic reason, not an empty list', async () => {
  failOn = 'CREATE TABLE IF NOT EXISTS exam_retake_requests';
  const res = await call('ADM', 'GET', '/api/admin/platform/exam-retake-requests');
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.degraded, true);
  assert.match(String(body.message || ''), /مقدرتش أجيب طلبات الإعادة/);
  failOn = null;
});

test('a failing teacher-directory ensure does not take the teacher portal down', async () => {
  failOn = 'CREATE TABLE IF NOT EXISTS academy_teacher_profiles';
  const res = await call('T1', 'GET', '/api/admin/platform/teacher-portal/me');
  assert.equal(res.status, 200, 'the teacher still gets their portal identity');
  const body = await res.json();
  assert.equal(body.success, true);
  failOn = null;
});
