// The Ministry paper fixes how many items are objective and how many are essay. A model that mixes
// types freely must not be able to change that split: the draft is built section by section.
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
const env = { DB: d1(db), AI_API_KEY: 'test-key', AI_API_URL: 'https://ai.example/v1/chat/completions' };
const ctx = { waitUntil() {} };
const call = (token, method, path, body) => worker.fetch(new Request('https://academy.example' + path, { method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }), env, ctx);

await call('bogus', 'GET', '/api/admin/platform/me');
try { db.exec('ALTER TABLE admin_sessions ADD COLUMN device_token_hash TEXT'); } catch {}
db.exec(`INSERT INTO admin_users(id,username,password_hash,role) VALUES (2,'ta','x','teacher')`);
db.prepare(`INSERT INTO admin_sessions(admin_id,token_hash,expires_at,device_token_hash) VALUES (2,?,datetime('now','+1 day'),'dev2')`).run(await hash('TA'));
db.prepare(`INSERT INTO account_devices(account_type,account_id,device_token_hash,status) VALUES ('teacher',2,'dev2','approved')`).run();
db.exec(`INSERT INTO subjects(id,name,grade) VALUES (1,'الفلسفة والمنطق','${G1}')`);
db.exec(`INSERT INTO teacher_assignments(teacher_admin_id,grade,subject) VALUES (2,'${G1}','الفلسفة والمنطق')`);

// A model that mostly follows the asked-for type but drifts on every fourth item, which is exactly the
// drift that used to turn the paper 15 / 6 into 14 / 7.
const realFetch = globalThis.fetch;
let calls = 0;
globalThis.fetch = async (url, init = {}) => {
  if (!String(url).includes('ai.example')) return realFetch(url, init);
  calls += 1;
  const prompt = String(JSON.parse(init.body || '{}')?.messages?.map((m) => m.content).join(' ') || '');
  const forced = /مقال قصير فقط/.test(prompt) ? 'essay' : /اختيار من متعدد فقط/.test(prompt) ? 'mcq' : '';
  const asked = Number((prompt.match(/عدد الأسئلة: (\d+)/) || [])[1]) || 6;
  const questions = [];
  for (let i = 0; i < asked; i += 1) {
    const other = forced === 'essay' ? 'mcq' : 'essay';
    const type = forced && i % 4 !== 3 ? forced : forced ? other : 'mcq';
    const essay = type === 'essay';
    questions.push({ type, question_text: 'سؤال رقم ' + calls + '-' + i + ' في الفلسفة والمنطق؟', options: essay ? undefined : ['أ', 'ب', 'ج', 'د'], correct_answer: essay ? undefined : 'أ', points: 1, unit: 'الفلسفة' });
  }
  return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ title: 'اختبار', questions }) } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
};
let teacherSeq = 0;
async function freshTeacher() {
  teacherSeq += 1;
  const id = 200 + teacherSeq;
  const token = 'T' + id;
  db.prepare(`INSERT OR REPLACE INTO admin_users(id,username,password_hash,role) VALUES (?,?,'x','teacher')`).run(id, 't' + id);
  db.prepare(`INSERT OR REPLACE INTO admin_sessions(admin_id,token_hash,expires_at,device_token_hash) VALUES (?,?,datetime('now','+1 day'),?)`).run(id, await hash(token), 'dev' + id);
  db.prepare(`INSERT OR REPLACE INTO account_devices(account_type,account_id,device_token_hash,status) VALUES ('teacher',?,?,'approved')`).run(id, 'dev' + id);
  db.prepare(`INSERT OR REPLACE INTO teacher_assignments(teacher_admin_id,grade,subject) VALUES (?,?,'الفلسفة والمنطق')`).run(id, G1);
  return token;
}
const draft = async (count) => call(await freshTeacher(), 'POST', '/api/admin/platform/teacher-portal/exams/ai-draft', { subject_id: 1, topic: 'المنهج كله', count });

test('a 21-item draft matches the paper 15 objective / 6 essay even when the model mixes types', async () => {
  calls = 0;
  const res = await draft(21);
  const body = await res.json();
  assert.equal(res.status, 201, JSON.stringify(body));
  const rows = db.prepare('SELECT type, COUNT(*) AS c FROM exam_questions WHERE exam_id=? GROUP BY type').all(body.id);
  const byType = Object.fromEntries(rows.map((r) => [r.type, r.c]));
  assert.equal(byType.mcq, 15, 'objective items follow the paper, got ' + JSON.stringify(byType));
  assert.equal(byType.essay, 6, 'essay items follow the paper, got ' + JSON.stringify(byType));
  const total = db.prepare('SELECT COUNT(*) AS c, SUM(points) AS p FROM exam_questions WHERE exam_id=?').get(body.id);
  assert.equal(total.c, 21);
  assert.equal(total.p, 30, 'the paper 30 marks are kept');
});
