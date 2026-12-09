// Drives the real worker against a real SQLite database with synthetic teacher sessions.
// A teacher sees and changes only their own lessons, and never approves extra views.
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
db.exec(fs.readFileSync(new URL('../migrations/004_teacher_assignments.sql', import.meta.url), 'utf8'));
db.exec('ALTER TABLE materials ADD COLUMN teacher_admin_id INTEGER');
const env = { DB: d1(db), VIDEOS: {} };
const ctx = { waitUntil() {} };
const call = (token, method, path, body) => worker.fetch(new Request('https://academy.example' + path, { method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }), env, ctx);
const json = async (res) => res.json().catch(() => ({}));


async function seed() {
  await call('bogus', 'GET', '/api/admin/platform/video/my-materials'); // creates the lazy tables
  try { db.exec('ALTER TABLE admin_sessions ADD COLUMN device_token_hash TEXT'); } catch {}
  db.exec(`INSERT INTO admin_users(id,username,password_hash,role) VALUES (1,'adm','x','super_admin'),(2,'ta','x','teacher'),(3,'tb','x','teacher')`);
  db.exec(`INSERT INTO subjects(id,name,grade) VALUES (1,'s','g')`);
  for (const [id, tok] of [[1, 'ADM'], [2, 'TA'], [3, 'TB']]) {
    db.prepare(`INSERT INTO admin_sessions(admin_id,token_hash,expires_at,device_token_hash) VALUES (?,?,datetime('now','+1 day'),?)`).run(id, await hash(tok), id === 1 ? null : 'dev' + id);
    if (id > 1) db.prepare(`INSERT INTO account_devices(account_type,account_id,device_token_hash,status) VALUES ('teacher',?,?,'approved')`).run(id, 'dev' + id);
  }
  db.exec(`INSERT INTO materials(id,subject_id,title,teacher_admin_id) VALUES (1,1,'درس أ',2),(2,1,'درس ب',3)`);
  await call('ADM', 'GET', '/api/admin/platform/video/materials/1/sections'); // creates video tables
  db.exec(`INSERT INTO video_sections(id,material_id,position,title,file_key) VALUES (1,1,1,'جزء أ','k1'),(2,2,1,'جزء ب','k2')`);
  db.exec(`INSERT INTO students(id,name) VALUES (5,'طالب'),(6,'طالب 2')`);
  db.exec(`INSERT INTO video_unlock_requests(id,section_id,student_id,reason,status) VALUES (1,1,5,'a','pending'),(2,2,6,'b','pending')`);
}
await seed();

test('a teacher sees only their own lessons', async () => {
  const a = await json(await call('TA', 'GET', '/api/admin/platform/video/my-materials'));
  assert.deepEqual(a.materials.map((m) => m.id), [1]);
  const b = await json(await call('TB', 'GET', '/api/admin/platform/video/my-materials'));
  assert.deepEqual(b.materials.map((m) => m.id), [2]);
  assert.equal((await call('ADM', 'GET', '/api/admin/platform/video/my-materials')).status, 403);
});

test('own sections readable, another teacher\'s lesson is 403 on every route', async () => {
  assert.equal((await call('TA', 'GET', '/api/admin/platform/video/materials/1/sections')).status, 200);
  assert.equal((await call('TA', 'GET', '/api/admin/platform/video/materials/2/sections')).status, 403);
  assert.equal((await call('TA', 'POST', '/api/admin/platform/video/materials/2/sections', { title: 'x', duration_seconds: 60, size_bytes: 10, content_type: 'video/mp4' })).status, 403);
  assert.equal((await call('TA', 'POST', '/api/admin/platform/video/materials/section/2/part?index=1')).status, 403);
  assert.equal((await call('TA', 'POST', '/api/admin/platform/video/materials/section/2/complete', { parts: [] })).status, 403);
  assert.equal((await call('TA', 'DELETE', '/api/admin/platform/video/materials/section/2')).status, 403);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM video_sections WHERE id=2').get().c, 1);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM video_sections WHERE material_id=2').get().c, 1);
});

test('own lesson: a teacher can add a section', async () => {
  const res = await call('TA', 'POST', '/api/admin/platform/video/materials/1/sections', { title: 'جديد', duration_seconds: 60, size_bytes: 10, content_type: 'video/mp4' });
  assert.equal(res.status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM video_sections WHERE material_id=1').get().c, 2);
});

test('unlock requests: a teacher sees only their own sections', async () => {
  const a = await json(await call('TA', 'GET', '/api/admin/platform/video/materials/unlock-requests'));
  assert.deepEqual(a.requests.map((r) => r.id), [1]);
  const b = await json(await call('TB', 'GET', '/api/admin/platform/video/materials/unlock-requests'));
  assert.deepEqual(b.requests.map((r) => r.id), [2]);
  const all = await json(await call('ADM', 'GET', '/api/admin/platform/video/materials/unlock-requests'));
  assert.deepEqual(all.requests.map((r) => r.id).sort(), [1, 2]);
});

test('a teacher can never approve or reject, even on their own section', async () => {
  for (const id of [1, 2]) for (const decision of ['approve', 'reject']) {
    assert.equal((await call('TA', 'POST', `/api/admin/platform/video/materials/unlock-requests/${id}/review`, { decision })).status, 403);
  }
  assert.deepEqual(db.prepare('SELECT status FROM video_unlock_requests ORDER BY id').all().map((r) => r.status), ['pending', 'pending']);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM video_entitlements').get().c, 0);
});

test('admin still approves', async () => {
  const res = await call('ADM', 'POST', '/api/admin/platform/video/materials/unlock-requests/1/review', { decision: 'approve', grant_views: 3 });
  assert.equal(res.status, 200, JSON.stringify(await json(res.clone())));
  assert.equal(db.prepare('SELECT status FROM video_unlock_requests WHERE id=1').get().status, 'approved');
});
