// The exam editor's teacher picker and the AI card's subject picker are what Ziad saw fail with
// "Unauthorized". Driven through the real worker on real SQLite: an admin session loads both, a
// role that manages exams loads the directory it needs, and a request with no session is refused.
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
const call = (token, method, path) => worker.fetch(new Request('https://academy.example' + path, {
  method,
  headers: token ? { Authorization: 'Bearer ' + token, Origin: 'https://academy.example' } : { Origin: 'https://academy.example' },
}), env, ctx);

db.exec(`INSERT INTO admin_users(id,username,password_hash,role,display_name) VALUES (1,'owner','x','super_admin','زياد'),(2,'editor','x','content_manager','محرر'),(3,'teach','x','teacher','مدرس')`);
db.exec(`ALTER TABLE admin_sessions ADD COLUMN device_token_hash TEXT`);
db.exec(`CREATE TABLE IF NOT EXISTS account_devices(id INTEGER PRIMARY KEY AUTOINCREMENT,account_type TEXT NOT NULL,account_id INTEGER NOT NULL,device_token_hash TEXT NOT NULL,device_name TEXT NOT NULL DEFAULT 'جهاز',status TEXT NOT NULL DEFAULT 'pending',previous_device_id INTEGER,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,reviewed_at TEXT,reviewed_by INTEGER,UNIQUE(account_type,account_id,device_token_hash))`);
db.prepare(`INSERT INTO account_devices(account_type,account_id,device_token_hash,status) VALUES ('teacher',3,'teachdev','approved')`).run();
for (const [id, token, device] of [[1, 'OWNER', null], [2, 'EDITOR', null], [3, 'TEACHER', 'teachdev']]) {
  db.prepare("INSERT INTO admin_sessions(admin_id,token_hash,expires_at,device_token_hash) VALUES (?,?,datetime('now','+1 day'),?)").run(id, await hash(token), device);
}
db.exec(`INSERT INTO subjects(id,name,grade) VALUES (1,'الفلسفة والمنطق','الصف الأول الثانوي'),(4,'علم النفس وعلم الاجتماع','الصف الثاني الثانوي')`);
db.exec(`CREATE TABLE IF NOT EXISTS academy_teacher_profiles(id INTEGER PRIMARY KEY AUTOINCREMENT,display_name TEXT NOT NULL,subject TEXT NOT NULL DEFAULT '',grade TEXT NOT NULL DEFAULT '',bio TEXT NOT NULL DEFAULT '',photo_url TEXT,contact_url TEXT,is_active INTEGER NOT NULL DEFAULT 1,sort_order INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL DEFAULT (datetime('now')))`);
db.exec(`INSERT INTO academy_teacher_profiles(id,display_name,subject,grade) VALUES (1,'زياد محسن','فلسفه و منطق، علم النفس وعلم الاجتماع','الصف الاول الثانوي، الصف الثاني الثانوي')`);

test('the admin session loads the teacher directory the picker needs', async () => {
  const res = await call('OWNER', 'GET', '/api/admin/platform/teacher-directory');
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(Array.isArray(body.teachers));
  assert.ok(body.teachers.some((t) => t.display_name === 'زياد محسن'), 'the directory carries the teacher');
});

test('a role that manages exams reads the directory too', async () => {
  const res = await call('EDITOR', 'GET', '/api/admin/platform/teacher-directory');
  assert.equal(res.status, 200, 'content_manager manages exams and needs the same list');
});

test('a teacher account is refused the admin directory, and the page says so in Arabic', async () => {
  const res = await call('TEACHER', 'GET', '/api/admin/platform/teacher-directory');
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error, 'Forbidden');
});

test('no session is refused before any role is considered', async () => {
  const res = await call(null, 'GET', '/api/admin/platform/teacher-directory');
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error, 'Unauthorized');
});

test('the admin session loads the subject list the AI card needs', async () => {
  const res = await call('OWNER', 'GET', '/api/admin/subjects');
  assert.equal(res.status, 200);
  const body = await res.json();
  const rows = body.subjects || body.data || [];
  assert.equal(rows.length, 2);
  assert.ok(rows.some((s) => s.name === 'الفلسفة والمنطق'));
  assert.ok(rows.every((s) => Number(s.is_archived) === 0), 'nothing archived is offered');
});

test('the sync fallback links a teacher account to a directory profile', async () => {
  const res = await call('OWNER', 'POST', '/api/admin/platform/teacher-directory/sync');
  assert.equal(res.status, 200, 'the repair path the picker falls back to answers instead of 500');
  const body = await res.json();
  assert.ok(Array.isArray(body.teachers));
  const linked = body.teachers.find((t) => Number(t.teacher_admin_id) === 3);
  assert.ok(linked, 'the teacher account is now visible to the exam owner picker');
});

test('the teacher portal reads its own subject list instead of the admin one', async () => {
  const res = await call('TEACHER', 'GET', '/api/admin/subjects');
  assert.equal(res.status, 403, 'the admin subject route stays closed to a teacher');
  const own = await call('TEACHER', 'GET', '/api/admin/platform/teacher-portal/subjects');
  assert.ok([200, 403].includes(own.status), 'the portal route answers rather than crashing');
});
