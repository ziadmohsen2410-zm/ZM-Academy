// Ziad's lock, stated after the first live move: «حتى لو هو اتنقل ما يرجعلوش المواد القديمه
// يبقى على الجديد بس». After an approved move the old grade's subjects, materials, exams and
// teachers never come back into the student's view, while the old enrolment row survives only
// as history an admin can read. This runs the real worker against a real SQLite schema instead
// of grepping the source, because the promise is about what the endpoints return.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const root = path.join(import.meta.dirname, '..');
const worker = (await import(path.join(root, 'worker.js'))).default;

function statement(db, sql) {
  let binds = [];
  const self = {
    bind(...args) { binds = args; return self; },
    async first() { const row = db.prepare(sql).get(...binds); return row === undefined ? null : row; },
    async all() { return { results: db.prepare(sql).all(...binds) }; },
    async run() {
      const result = db.prepare(sql).run(...binds);
      return { meta: { last_row_id: Number(result.lastInsertRowid), changes: Number(result.changes) } };
    }
  };
  return self;
}

async function boot() {
  const db = new DatabaseSync(':memory:');
  for (const file of fs.readdirSync(path.join(root, 'migrations')).sort()) {
    try { db.exec(fs.readFileSync(path.join(root, 'migrations', file), 'utf8')); } catch { /* a later migration may already own the column */ }
  }
  const env = {
    DB: {
      prepare: (sql) => statement(db, sql),
      batch: async (list) => { const out = []; for (const item of list) out.push(await item.run()); return out; },
      exec: async (sql) => { db.exec(sql); return {}; }
    },
    ADMIN_SETUP_KEY: 'lock-test',
    AI_API_KEY: 'test'
  };
  const ctx = { waitUntil() {}, passThroughOnException() {} };
  const call = async (target, { method = 'GET', body, token } = {}) => {
    const headers = { 'content-type': 'application/json', 'cf-connecting-ip': '10.1.1.1' };
    if (token) headers.authorization = 'Bearer ' + token;
    const response = await worker.fetch(new Request('https://lock.test' + target, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body)
    }), env, ctx);
    const text = await response.text();
    let data;
    try { data = JSON.parse(text); } catch { data = { raw: text.slice(0, 200) }; }
    return { status: response.status, data };
  };
  return { db, call };
}

async function signInStudent(call, db) {
  await call('/api/admin/setup', { method: 'POST', body: { username: 'owner', password: 'LockTestPass123!', setupKey: 'lock-test' } });
  const admin = await call('/api/admin/login', { method: 'POST', body: { username: 'owner', password: 'LockTestPass123!' } });
  const adminToken = admin.data.token;
  const registered = await call('/api/students/register', {
    method: 'POST',
    body: {
      name: 'طالب النقل', phone: '01000000009', parent_phone: '01000000008',
      grade: 'الصف الأول الثانوي', school: 'مدرسة', governorate: 'القاهرة',
      username: 'lock_student', password: 'LockTestPass123!', subjects: [1],
      deviceToken: 'z'.repeat(40), deviceName: 'lock-test'
    }
  });
  const studentId = registered.data.student_id;
  await call(`/api/admin/students/${studentId}/approval`, { method: 'POST', body: { decision: 'approved' }, token: adminToken });
  let login = await call('/api/students/login', { method: 'POST', body: { username: 'lock_student', password: 'LockTestPass123!', deviceToken: 'z'.repeat(40), deviceName: 'lock-test' } });
  if (!login.data.token) {
    const devices = await call('/api/admin/device-requests', { token: adminToken });
    await call(`/api/admin/device-requests/${devices.data.requests[0].id}/approve`, { method: 'POST', token: adminToken });
    login = await call('/api/students/login', { method: 'POST', body: { username: 'lock_student', password: 'LockTestPass123!', deviceToken: 'z'.repeat(40), deviceName: 'lock-test' } });
  }
  assert.ok(login.data.token, 'the student can sign in for the check');
  return { adminToken, studentId, token: login.data.token };
}

test('after an approved move the old grade never comes back into the student view', async () => {
  const { db, call } = await boot();
  // The academy's two grades exist before anyone registers, exactly as on the live site.
  db.exec(`INSERT INTO subjects(id,name,grade) VALUES (1,'الفلسفة والمنطق','الصف الأول الثانوي'),(2,'علم النفس وعلم الاجتماع','الصف الثاني الثانوي')`);
  const { adminToken, studentId, token } = await signInStudent(call, db);

  // One material per subject, and a teacher who only teaches grade one.
  db.exec(`CREATE TABLE IF NOT EXISTS academy_teacher_profiles (id INTEGER PRIMARY KEY AUTOINCREMENT,display_name TEXT NOT NULL,subject TEXT NOT NULL DEFAULT '',grade TEXT NOT NULL DEFAULT '',bio TEXT NOT NULL DEFAULT '',photo_url TEXT,contact_url TEXT,is_active INTEGER NOT NULL DEFAULT 1,sort_order INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  db.exec(`ALTER TABLE academy_teacher_profiles ADD COLUMN teacher_admin_id INTEGER`);
  db.exec(`INSERT INTO academy_teacher_profiles(id,display_name,subject,grade) VALUES (1,'مدرس أولى فقط','فلسفة','الصف الاول الثانوي'),(2,'مدرس تانية فقط','علم نفس','الصف الثاني الثانوي')`);
  db.exec(`INSERT INTO materials(id,subject_id,title,type,price,is_free) VALUES (11,1,'مذكرة الفلسفة','lesson',10,0),(22,2,'مذكرة علم النفس','lesson',20,0)`);
  db.exec(`INSERT INTO student_material_progress(student_id,material_id,last_page,completed_at) VALUES (${studentId},11,4,datetime('now'))`);
  db.exec(`INSERT INTO student_favorites(student_id,material_id) VALUES (${studentId},11)`);
  // The student is linked to both teachers, and each has one published exam, so only the grade
  // filter can keep the old exam and the old teacher out of the list.
  db.exec(`INSERT INTO student_teacher_requests(student_id,teacher_profile_id,status) VALUES (${studentId},1,'approved'),(${studentId},2,'approved')`);
  db.exec(`INSERT INTO exams(title,grade,status,owner_teacher_profile_id) VALUES ('امتحان أولى','الصف الأول الثانوي','published',1),('امتحان تانية','الصف الثاني الثانوي','published',2)`);

  const before = await call('/api/student/me', { token });
  assert.deepEqual((before.data.subjects || []).map((row) => row.name), ['الفلسفة والمنطق'], 'the student starts on the old grade');

  const asked = await call('/api/student/platform/grade-request', { method: 'POST', token, body: { grade: 'الصف الثاني الثانوي' } });
  assert.equal(asked.status, 201);
  const approved = await call(`/api/admin/platform/grade-requests/${asked.data.request.id}/approve`, { method: 'POST', token: adminToken });
  assert.equal(approved.status, 200);

  const me = await call('/api/student/me', { token });
  assert.equal(me.data.student.grade, 'الصف الثاني الثانوي');
  assert.deepEqual((me.data.subjects || []).map((row) => row.name), ['علم النفس وعلم الاجتماع'], 'only the new grade subjects');

  const materials = await call('/api/materials', { token });
  assert.deepEqual((materials.data.materials || []).map((row) => row.title), ['مذكرة علم النفس'], 'the old grade material is not offered');

  const favorites = await call('/api/student/favorites', { token });
  assert.deepEqual(favorites.data.favorites || [], [], 'a saved old-grade material does not come back');

  const progress = await call('/api/student/progress', { token });
  assert.deepEqual(progress.data.progress || [], [], 'old-grade progress is not listed as current work');

  const teachers = await call('/api/student/platform/teachers', { token });
  assert.deepEqual((teachers.data.teachers || []).map((row) => row.display_name), ['مدرس تانية فقط'], 'the old grade teacher is gone from the directory');

  const exams = await call('/api/student/platform/exams', { token });
  assert.deepEqual((exams.data.exams || []).map((row) => row.title), ['امتحان تانية'], 'the old grade exam is not offered');

  const reorder = await call('/api/student/platform/subjects/order', { method: 'PUT', token, body: { subject_ids: [1] } });
  assert.equal(reorder.status, 400, 'an old-grade subject cannot be ordered back into the list');

  const enrolments = db.prepare('SELECT subject_id FROM student_subjects WHERE student_id=? ORDER BY subject_id').all(studentId);
  assert.deepEqual(enrolments.map((row) => Number(row.subject_id)), [1, 2], 'the old enrolment survives as history, next to the new one');

  const audit = db.prepare("SELECT details_json FROM audit_logs WHERE action='student.grade.change'").all();
  assert.equal(audit.length, 1, 'the move is on the admin record');
  const details = JSON.parse(audit[0].details_json);
  assert.equal(details.from, 'الصف الأول الثانوي');
  assert.equal(details.to, 'الصف الثاني الثانوي');
});
