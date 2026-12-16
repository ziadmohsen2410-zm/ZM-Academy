// A teacher's submitted exam has to reach the admin dashboard: a bell item for the admins who
// review exams, and a row in the review queue behind the "بانتظار قرارك" card. Before this the
// submit only changed the exam status, so the dashboard never moved.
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
db.prepare(`INSERT INTO admin_sessions(admin_id,token_hash,expires_at,device_token_hash) VALUES (1,?,datetime('now','+1 day'),'dev1')`).run(await hash('ADMIN'));
db.prepare(`INSERT INTO admin_sessions(admin_id,token_hash,expires_at,device_token_hash) VALUES (2,?,datetime('now','+1 day'),'dev2')`).run(await hash('TA'));
db.prepare(`INSERT INTO account_devices(account_type,account_id,device_token_hash,status) VALUES ('teacher',1,'dev1','approved')`).run();
db.prepare(`INSERT INTO account_devices(account_type,account_id,device_token_hash,status) VALUES ('teacher',2,'dev2','approved')`).run();
db.exec(`INSERT INTO subjects(id,name,grade) VALUES (1,'الفلسفة والمنطق','${G1}')`);
db.exec(`INSERT INTO teacher_assignments(teacher_admin_id,grade,subject) VALUES (2,'${G1}','الفلسفة والمنطق')`);

const question = { type: 'mcq', question_text: '«العلم نور». تشير المقولة السابقة إلى…', options: ['قيمة العلم', 'رفض التعليم'], correct_answer: 'قيمة العلم', points: 1 };

test('a submitted exam lands in the admin bell and in the review queue', async () => {
  const res = await call('TA', 'POST', '/api/admin/platform/teacher-portal/exams', { title: 'اختبار الفلسفة', subject_id: 1, questions: [question] });
  const body = await res.json();
  assert.equal(res.status, 201, JSON.stringify(body));
  assert.equal(body.status, 'pending_review');

  const inbox = await (await call('ADMIN', 'GET', '/api/admin/platform/notifications/inbox')).json();
  const titles = (inbox.notifications || []).map((n) => n.title);
  assert.ok(titles.includes('اختبار جديد بانتظار المراجعة'), 'the admin bell carries the review request: ' + JSON.stringify(titles));

  const summary = await (await call('ADMIN', 'GET', '/api/admin/platform/pending-summary')).json();
  const row = (summary.items || []).find((i) => i.key === 'exam-reviews');
  assert.ok(row, 'the dashboard queue has an exam review row: ' + JSON.stringify(summary.items));
  assert.equal(row.count, 1);
  assert.equal(row.section, 'exams', 'the row opens the exams section');
});

test('sending an existing draft for review reaches the dashboard too, once', async () => {
  db.prepare(`INSERT INTO exams(id,title,grade,status,created_by) VALUES (77,'مسودة الجبر','${G1}','draft','ta')`).run();
  db.prepare(`INSERT INTO exam_questions(exam_id,type,question_text,options_json,correct_answer_json,points,order_index) VALUES (77,'mcq','سؤال؟','["أ","ب"]','"أ"',1,0)`).run();
  const res = await call('TA', 'POST', '/api/admin/platform/teacher-portal/exams/77/submit');
  assert.equal(res.status, 200, JSON.stringify(await res.json()));

  const inbox = await (await call('ADMIN', 'GET', '/api/admin/platform/notifications/inbox')).json();
  const mine = (inbox.notifications || []).filter((n) => String(n.body || '').includes('مسودة الجبر'));
  assert.equal(mine.length, 1, 'one bell item for the draft that went for review');

  const summary = await (await call('ADMIN', 'GET', '/api/admin/platform/pending-summary')).json();
  assert.equal((summary.items || []).find((i) => i.key === 'exam-reviews').count, 2);

  const again = await call('TA', 'POST', '/api/admin/platform/teacher-portal/exams/77/submit');
  assert.equal(again.status, 409, 'a second submit of the same exam is refused, so it cannot duplicate');
});

test('the teacher who submitted does not get their own review request', async () => {
  const inbox = await (await call('TA', 'GET', '/api/admin/platform/notifications/inbox')).json();
  const titles = (inbox.notifications || []).map((n) => n.title);
  assert.equal(titles.includes('اختبار جديد بانتظار المراجعة'), false, 'teachers only hold the dashboard permission, so they are not reviewers: ' + JSON.stringify(titles));
});
