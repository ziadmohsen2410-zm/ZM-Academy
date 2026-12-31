// Print requests end to end: the student files a request (no download, no
// sending), the admin is notified, lists it, and completing it updates the
// status and tells the student.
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

db.exec(`INSERT INTO students(id,name,phone,grade) VALUES (1,'طالب تجريبي','01000000001','الصف الأول الثانوي')`);
db.exec(`CREATE TABLE IF NOT EXISTS account_devices (
  id INTEGER PRIMARY KEY AUTOINCREMENT, account_type TEXT NOT NULL, account_id INTEGER NOT NULL,
  device_token_hash TEXT NOT NULL, device_name TEXT NOT NULL DEFAULT 'جهاز', status TEXT NOT NULL DEFAULT 'pending',
  previous_device_id INTEGER, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, reviewed_at TEXT, reviewed_by INTEGER,
  UNIQUE(account_type, account_id, device_token_hash))`);
db.prepare(`INSERT INTO account_devices(account_type,account_id,device_token_hash,status) VALUES ('student',1,'dev1','approved')`).run();
db.prepare(`INSERT INTO student_sessions(student_id,token_hash,device_token_hash,expires_at) VALUES (1,?,'dev1',datetime('now','+1 day'))`).run(await hash('S1'));
db.prepare(`INSERT INTO admin_users(id,username,password_hash,role,display_name) VALUES (1,'root','x','super_admin','root')`).run();
db.prepare(`INSERT INTO admin_sessions(admin_id,token_hash,expires_at,device_token_hash) VALUES (1,?,datetime('now','+1 day'),'devA')`).run(await hash('A1'));
db.exec(`INSERT INTO subjects(id,name,grade) VALUES (11,'الفلسفة والمنطق','الصف الأول الثانوي')`);
db.exec(`INSERT INTO student_subjects(student_id,subject_id) VALUES (1,11)`);
db.exec(`ALTER TABLE materials ADD COLUMN teacher_admin_id INTEGER`);
db.exec(`INSERT INTO materials(id,subject_id,title,type,price,is_free,file_key) VALUES (21,11,'مذكرة الفلسفة','pdf',0,1,'materials/21.pdf')`);

test('printing off in admin refuses the request', async () => {
  const res = await call('S1', 'POST', '/api/student/print-requests', { material_id: 21 });
  assert.equal(res.status, 403);
});

test('student request is stored, admin notified, duplicate reuses the pending request', async () => {
  await call('A1', 'PUT', '/api/admin/platform/settings', { general: { printEnabled: true, printWhatsapp: '01000000002', printLibraryName: 'مكتبة الأكاديمية', printMessage: '' } });
  const res = await call('S1', 'POST', '/api/student/print-requests', { material_id: 21, library_name: 'مكتبة الطالب', library_whatsapp: '01000000003' });
  assert.equal(res.status, 201, JSON.stringify(await res.clone().json()));
  const body = await res.json();
  assert.ok(body.request_id > 0);
  const row = db.prepare(`SELECT * FROM print_requests WHERE id=?`).get(body.request_id);
  assert.equal(row.student_name, 'طالب تجريبي');
  assert.equal(row.student_phone, '01000000001');
  assert.equal(row.material_title, 'مذكرة الفلسفة');
  assert.equal(row.subject_name, 'الفلسفة والمنطق');
  assert.equal(row.grade, 'الصف الأول الثانوي');
  assert.equal(row.library_whatsapp, '201000000003');
  assert.equal(row.status, 'pending');
  const note = db.prepare(`SELECT * FROM user_notifications WHERE user_type='admin' AND title='طلب طباعة جديد'`).get();
  assert.ok(note, 'admin bell carries the print request');
  const again = await call('S1', 'POST', '/api/student/print-requests', { material_id: 21 });
  const againBody = await again.json();
  assert.equal(againBody.duplicate, true);
  assert.equal(againBody.request_id, body.request_id);
});

test('admin lists the request and completing it updates status and notifies the student', async () => {
  const list = await (await call('A1', 'GET', '/api/admin/platform/print-requests')).json();
  assert.equal(list.requests.length, 1);
  assert.equal(list.settings.printLibraryName, 'مكتبة الأكاديمية');
  const id = list.requests[0].id;
  const done = await call('A1', 'POST', `/api/admin/platform/print-requests/${id}/complete`,
    { sent_to_name: 'مكتبة الطالب', sent_to_whatsapp: '201000000003' });
  assert.equal(done.status, 200, JSON.stringify(await done.clone().json()));
  const row = db.prepare(`SELECT * FROM print_requests WHERE id=?`).get(id);
  assert.equal(row.status, 'completed');
  assert.equal(row.sent_to_name, 'مكتبة الطالب');
  assert.ok(row.completed_at);
  const note = db.prepare(`SELECT * FROM user_notifications WHERE user_type='student' AND title='طلب الطباعة اتبعت للمكتبة'`).get();
  assert.ok(note, 'student bell carries the completion');
});

test('saving general settings never wipes the print library setup', async () => {
  await call('A1', 'PUT', '/api/admin/platform/settings', { general: { academyName: 'ZM Academy' } });
  const list = await (await call('A1', 'GET', '/api/admin/platform/print-requests')).json();
  assert.equal(list.settings.printEnabled, true);
  assert.equal(list.settings.printWhatsapp, '01000000002');
  assert.equal(list.settings.printLibraryName, 'مكتبة الأكاديمية');
});
