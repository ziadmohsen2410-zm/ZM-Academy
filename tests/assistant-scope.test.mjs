// Both assistants answer inside a scope read from the session's own record: a student only inside
// their own grade and subjects, an admin only on the pairs the Ministry blueprints cover.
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
const env = { DB: d1(db), ALLOWED_ORIGINS: 'https://academy.example', AI_API_KEY: 'k', AI_API_URL: 'https://ai.example/v1/chat/completions' };
const ctx = { waitUntil() {} };
const call = (token, method, path, body) => worker.fetch(new Request('https://academy.example' + path, {
  method,
  headers: { Authorization: 'Bearer ' + token, Origin: 'https://academy.example', 'Content-Type': 'application/json' },
  body: body ? JSON.stringify(body) : undefined,
}), env, ctx);

const realFetch = globalThis.fetch;
let lastSystem = '';
globalThis.fetch = async (url, init = {}) => {
  if (!String(url).includes('ai.example')) return realFetch(url, init);
  try { lastSystem = JSON.parse(init.body).messages[0].content; } catch { lastSystem = ''; }
  return new Response(JSON.stringify({ choices: [{ message: { content: 'تمام.' } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
};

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
db.prepare(`INSERT INTO admin_users(id,username,password_hash,role,display_name) VALUES (1,'root','x','super_admin','root')`).run();
db.prepare(`INSERT INTO admin_sessions(admin_id,token_hash,expires_at,device_token_hash) VALUES (1,?,datetime('now','+1 day'),'devA')`).run(await hash('A1'));

db.exec(`CREATE TABLE IF NOT EXISTS academy_teacher_profiles(id INTEGER PRIMARY KEY AUTOINCREMENT,display_name TEXT NOT NULL,subject TEXT NOT NULL DEFAULT '',grade TEXT NOT NULL DEFAULT '',bio TEXT NOT NULL DEFAULT '',phone TEXT NOT NULL DEFAULT '',photo_url TEXT,teacher_admin_id INTEGER)`);
db.exec(`INSERT INTO academy_teacher_profiles(id,display_name,subject,grade) VALUES (9,'مدرس الفلسفة','الفلسفة والمنطق','الصف الأول الثانوي')`);
db.exec(`CREATE TABLE IF NOT EXISTS student_teacher_requests(id INTEGER PRIMARY KEY AUTOINCREMENT,student_id INTEGER NOT NULL,teacher_profile_id INTEGER NOT NULL,status TEXT NOT NULL DEFAULT 'pending',requested_at TEXT NOT NULL DEFAULT (datetime('now')))`);
db.exec(`INSERT INTO student_teacher_requests(student_id,teacher_profile_id,status) VALUES (1,9,'approved')`);
db.exec(`CREATE TABLE IF NOT EXISTS ai_logs(id INTEGER PRIMARY KEY AUTOINCREMENT,actor_type TEXT,actor_id INTEGER,tool TEXT,prompt_preview TEXT,response_status TEXT,created_at TEXT DEFAULT (datetime('now')))`);

test('the same subject spelled two ways appears once in the student scope', async () => {
  db.exec(`INSERT INTO academy_teacher_profiles(id,display_name,subject,grade) VALUES (10,'مدرس تاني','فلسفه و منطق','الصف الأول الثانوي')`);
  db.exec(`INSERT INTO student_teacher_requests(student_id,teacher_profile_id,status) VALUES (1,10,'approved')`);
  lastSystem = '';
  const res = await call('S1', 'POST', '/api/student/platform/ai', { prompt: 'ملخص سريع' });
  assert.equal(res.status, 200);
  const spelled = (lastSystem.match(/الفلسفة والمنطق/g) || []).length;
  const other = (lastSystem.match(/فلسفه و منطق/g) || []).length;
  assert.ok((spelled > 0) !== (other > 0), 'only one spelling of the subject reaches the prompt: ' + lastSystem.slice(-260));
});

test('the student assistant is scoped to that student own grade and subjects', async () => {
  lastSystem = '';
  const res = await call('S1', 'POST', '/api/student/platform/ai', { prompt: 'اشرح لي درس في تانية ثانوي' });
  assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
  assert.match(lastSystem, /الصف الأول الثانوي/);
  assert.match(lastSystem, /الفلسفة والمنطق/);
  assert.match(lastSystem, /خارج نطاقك/);
});

test('the admin assistant works on the blueprint pairs and names the ones without a paper', async () => {
  db.exec(`CREATE TABLE IF NOT EXISTS exam_blueprints(id INTEGER PRIMARY KEY AUTOINCREMENT,subject_name TEXT NOT NULL,grade TEXT NOT NULL,system TEXT NOT NULL DEFAULT 'general',blueprint_type TEXT NOT NULL DEFAULT 'per_item',academic_year TEXT NOT NULL DEFAULT '2026-2027',spec_json TEXT)`);
  db.exec(`CREATE TABLE IF NOT EXISTS archived_subjects(id INTEGER PRIMARY KEY,subject_id INTEGER)`);
  db.exec(`INSERT INTO subjects(id,name,grade) VALUES (11,'الفلسفة والمنطق','الصف الأول الثانوي'),(12,'الفيزياء','الصف الثاني الثانوي')`);
  db.exec(`INSERT INTO exam_blueprints(subject_name,grade,system,blueprint_type,academic_year,spec_json) VALUES ('الفلسفة والمنطق','الصف الأول الثانوي','general','per_item','2026-2027','{}')`);
  lastSystem = '';
  const res = await call('A1', 'POST', '/api/admin/platform/ai', { prompt: 'جهزلي خطة امتحانات الشهر', mode: 'admin_assistant' });
  assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
  assert.match(lastSystem, /الفلسفة والمنطق — الصف الأول الثانوي/);
  assert.match(lastSystem, /من غير ورقة وزارية/);
  assert.match(lastSystem, /الفيزياء — الصف الثاني الثانوي/);
  assert.match(lastSystem, /ما تخترعش أرقام/);
});

test('a 1st-secondary student never gets 2nd-secondary psychology in scope (Ziad 2026-12-31)', async () => {
  db.exec(`INSERT INTO academy_teacher_profiles(id,display_name,subject,grade) VALUES (11,'مدرس علم النفس','علم النفس وعلم الاجتماع','الصف الثاني الثانوي')`);
  db.exec(`INSERT INTO student_teacher_requests(student_id,teacher_profile_id,status) VALUES (1,11,'approved')`);
  lastSystem = '';
  const res = await call('S1', 'POST', '/api/student/platform/ai', { prompt: 'عندي مواد ايه واشرح لي علم النفس' });
  assert.equal(res.status, 200);
  assert.match(lastSystem, /الفلسفة والمنطق/);
  assert.doesNotMatch(lastSystem.split('التزم بخطط')[0], /علم النفس/);
  assert.match(lastSystem, /وزارة التربية والتعليم/);
  assert.match(lastSystem, /مش من منهج صفه/);
});
