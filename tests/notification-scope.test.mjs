// Notifications must reach the role they are meant for. A teacher is an admin_users row, so a
// broadcast to "admins" used to land in a teacher's bell; the recipient resolution now excludes
// the teacher role for every admin queue, whatever permission the event names.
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

const G1 = 'الصف الأول الثانوي';
const db = new DatabaseSync(':memory:');
db.exec(fs.readFileSync(new URL('../migrations/003_preview_legacy_core.sql', import.meta.url), 'utf8'));
db.exec(fs.readFileSync(new URL('../migrations/004_teacher_assignments.sql', import.meta.url), 'utf8'));
const env = { DB: d1(db) };
const ctx = { waitUntil() {} };
const call = (token, method, path, body) => worker.fetch(new Request('https://academy.example' + path, { method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }), env, ctx);

await call('bogus', 'GET', '/api/admin/platform/me');
try { db.exec('ALTER TABLE admin_sessions ADD COLUMN device_token_hash TEXT'); } catch {}
db.exec(`INSERT INTO admin_users(id,username,password_hash,role) VALUES (1,'boss','x','admin')`);
db.exec(`INSERT INTO admin_users(id,username,password_hash,role) VALUES (2,'ta','x','teacher')`);
db.exec(`INSERT INTO admin_users(id,username,password_hash,role) VALUES (3,'boss2','x','admin')`);
db.prepare(`INSERT INTO admin_sessions(admin_id,token_hash,expires_at,device_token_hash) VALUES (1,?,datetime('now','+1 day'),'dev1')`).run(await hash('ADMIN'));
db.prepare(`INSERT INTO admin_sessions(admin_id,token_hash,expires_at,device_token_hash) VALUES (2,?,datetime('now','+1 day'),'dev2')`).run(await hash('TA'));
db.prepare(`INSERT INTO admin_sessions(admin_id,token_hash,expires_at,device_token_hash) VALUES (3,?,datetime('now','+1 day'),'dev1')`).run(await hash('ADMIN2'));
db.prepare(`INSERT INTO account_devices(account_type,account_id,device_token_hash,status) VALUES ('teacher',1,'dev1','approved')`).run();
db.prepare(`INSERT INTO account_devices(account_type,account_id,device_token_hash,status) VALUES ('teacher',2,'dev2','approved')`).run();
db.exec(`INSERT INTO subjects(id,name,grade) VALUES (1,'الفلسفة والمنطق','${G1}')`);
db.exec(`INSERT INTO teacher_assignments(teacher_admin_id,grade,subject) VALUES (2,'${G1}','الفلسفة والمنطق')`);

const inboxTitles = async (token) => {
  const d = await (await call(token, 'GET', '/api/admin/platform/notifications/inbox')).json();
  return (d.notifications || []).map((n) => n.title);
};

test('an admin device broadcast never reaches a teacher', async () => {
  // a new device asks for approval on the teacher's own account
  db.prepare(`INSERT INTO account_devices(account_type,account_id,device_token_hash,status,device_name) VALUES ('teacher',2,'dev3','pending','جهاز جديد')`).run();
  const deviceId = db.prepare("SELECT id FROM account_devices WHERE device_token_hash='dev3'").get().id;
  const approval = await call('ADMIN', 'POST', `/api/admin/device-requests/${deviceId}/approve`);
  assert.equal(approval.status, 200, 'the approval itself works: ' + JSON.stringify(await approval.json()));
  // Approving a device signs the other devices of that account out, which is the intended rule,
  // so the teacher signs in again on the approved device before reading their bell.
  db.prepare(`INSERT INTO admin_sessions(admin_id,token_hash,expires_at,device_token_hash) VALUES (2,?,datetime('now','+1 day'),'dev3')`).run(await hash('TA2'));

  const adminTitles = await inboxTitles('ADMIN2');
  const teacherTitles = await inboxTitles('TA2');
  assert.ok(adminTitles.includes('تم اعتماد طلب جهاز'), 'the admin who reviews gets the admin copy: ' + JSON.stringify(adminTitles));
  assert.equal(teacherTitles.includes('تم اعتماد طلب جهاز'), false, 'a teacher never gets the admin copy: ' + JSON.stringify(teacherTitles));
  assert.equal(teacherTitles.includes('جهاز جديد بانتظار موافقتك'), false, 'nor the pending-device alert: ' + JSON.stringify(teacherTitles));
  assert.ok(teacherTitles.includes('تم اعتماد جهازك'), 'but the teacher does get their own device news: ' + JSON.stringify(teacherTitles));
});

test('an exam review request reaches only the admins who review exams', async () => {
  const res = await call('TA2', 'POST', '/api/admin/platform/teacher-portal/exams', {
    title: 'اختبار الفلسفة', subject_id: 1,
    questions: [{ type: 'mcq', question_text: '«العلم نور». تشير المقولة السابقة إلى…', options: ['قيمة العلم', 'رفض التعليم'], correct_answer: 'قيمة العلم', points: 1 }]
  });
  assert.equal(res.status, 201, JSON.stringify(await res.json()));
  const adminTitles = await inboxTitles('ADMIN');
  const teacherTitles = await inboxTitles('TA2');
  assert.ok(adminTitles.includes('اختبار جديد بانتظار المراجعة'), JSON.stringify(adminTitles));
  assert.equal(teacherTitles.includes('اختبار جديد بانتظار المراجعة'), false, JSON.stringify(teacherTitles));
});

test('a teacher sees no admin queue item of any kind', async () => {
  const teacherTitles = await inboxTitles('TA2');
  const adminOnly = ['تم اعتماد طلب جهاز', 'تم رفض طلب جهاز', 'جهاز جديد بانتظار موافقتك', 'اختبار جديد بانتظار المراجعة', 'محتوى جديد بانتظار المراجعة', 'طلب شراء جديد بانتظار الاعتماد', 'طلب تسجيل جديد بانتظار موافقتك', 'طلب حذف إشعار'];
  const leaked = teacherTitles.filter((t) => adminOnly.includes(t));
  assert.deepEqual(leaked, [], 'no admin queue item in a teacher bell: ' + JSON.stringify(teacherTitles));
});

test('a grade broadcast reaches only linked parents of that grade', async () => {
  db.exec(fs.readFileSync(new URL('../migrations/001_platform_core.sql', import.meta.url), 'utf8'));
  db.exec(`INSERT INTO students(id,name,grade) VALUES (1,'طالب الصف','${G1}'),(2,'طالب آخر','الصف الثاني الثانوي')`);
  db.exec(`INSERT INTO parents(id,name,username,password_hash) VALUES (1,'ولي مرتبط','p1','x'),(2,'ولي غير مرتبط','p2','x')`);
  db.exec(`INSERT INTO parent_student_links(parent_id,student_id,status) VALUES (1,1,'approved'),(2,2,'approved')`);
  const res = await call('ADMIN', 'POST', '/api/admin/platform/notifications', {
    title: 'إشعار الصف', body: 'نص الإشعار', audience_type: 'grade', audience_value: G1
  });
  const data = await res.json();
  assert.equal(res.status, 200, JSON.stringify(data));
  assert.equal(data.recipients, 2, 'one grade student plus only their linked parent: ' + JSON.stringify(data));
});
