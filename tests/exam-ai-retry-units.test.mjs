// The exam assistant retries a failed model call once inside the same request, names the stage
// that broke when it still fails, and tags a draft to the unit its topic names so the coverage
// warning only fires when coverage is genuinely missing.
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

const realFetch = globalThis.fetch;
let calls = 0;
let plan = [];           // per-call behaviour: 'fail' or 'ok'
let withUnit = true;
globalThis.fetch = async (url, init = {}) => {
  if (!String(url).includes('ai.example')) return realFetch(url, init);
  const mode = plan[calls] || 'ok';
  calls += 1;
  if (mode === 'fail') return new Response('upstream down', { status: 500 });
  const questions = [0, 1, 2].map((i) => ({
    type: 'mcq',
    question_text: '«العلم نور». تشير المقولة السابقة إلى… ' + calls + '-' + i,
    options: ['أ', 'ب', 'ج', 'د'],
    correct_answer: 'أ',
    points: 1,
    ...(withUnit ? { unit: 'الوحدة الأولى: الفلسفة' } : {}),
  }));
  return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ title: 'اختبار', questions }) } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
};

const draft = (topic, count = 3) => call('TA', 'POST', '/api/admin/platform/teacher-portal/exams/ai-draft', { subject_id: 1, topic, count });

test('a failed model call is retried once inside the same request', async () => {
  calls = 0; plan = ['fail']; withUnit = true;
  const res = await draft('المنهج كله');
  const body = await res.json();
  assert.equal(res.status, 201, JSON.stringify(body));
  assert.equal(body.delivered, 3);
  assert.equal(calls, 2, 'one failed call and one retry: ' + calls);
});

test('a provider that keeps failing names the stage instead of a generic line', async () => {
  calls = 0; plan = ['fail', 'fail', 'fail', 'fail']; withUnit = true;
  const res = await draft('المنهج كله');
  const body = await res.json();
  assert.equal(res.status, 502, JSON.stringify(body));
  assert.equal(body.stage, 'provider_http_500', JSON.stringify(body));
  assert.match(body.error, /خطأ 500/, body.error);
  assert.equal(/تعذر تجهيز المسودة الآن/.test(body.error), false, 'the generic line is gone: ' + body.error);
});

test('a draft on a unit topic is tagged to that unit, so the coverage warning stays quiet', async () => {
  calls = 0; plan = []; withUnit = false;
  const res = await draft('الوحدة الأولى: الفلسفة');
  const body = await res.json();
  assert.equal(res.status, 201, JSON.stringify(body));
  assert.equal(body.coverage_warning, null, 'no warning when the draft is on the unit it names: ' + JSON.stringify(body.coverage_warning));
  const first = (body.coverage || []).find((unit) => unit.label === 'الوحدة الأولى: الفلسفة');
  assert.ok(first, JSON.stringify(body.coverage));
  assert.equal(first.covered, true);
});

test('the assistant never writes a true/false question', async () => {
  calls = 0; plan = []; withUnit = true;
  const seen = [];
  const wrapped = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).includes('ai.example')) seen.push(JSON.parse(init.body).messages.map((m) => m.content).join('\n'));
    return wrapped(url, init);
  };
  await draft('المنهج كله');
  globalThis.fetch = wrapped;
  const prompt = seen.join('\n');
  assert.match(prompt, /ممنوع تمامًا أي سؤال صح أو خطأ/, 'the prompt forbids true/false');
  assert.equal(/الأنواع المسموحة: mcq وtrue_false/.test(prompt), false, 'true/false is no longer an allowed type');
});

test('a true/false question coming back from a model is dropped, not stored', async () => {
  calls = 0; plan = []; withUnit = true;
  const wrapped = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    if (!String(url).includes('ai.example')) return wrapped(url, init);
    calls += 1;
    const questions = [
      { type: 'mcq', question_text: '«العلم نور». تشير المقولة السابقة إلى… ' + calls, options: ['أ', 'ب', 'ج', 'د'], correct_answer: 'أ', points: 1 },
      { type: 'true_false', question_text: 'سؤال صح أو خطأ ' + calls, correct_answer: true, points: 1 },
      { type: 'essay', question_text: 'حلل المقولة السابقة ' + calls, points: 2 },
    ];
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ title: 'اختبار', questions }) } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const res = await draft('المنهج كله', 3);
  globalThis.fetch = wrapped;
  const body = await res.json();
  assert.equal(res.status, 201, JSON.stringify(body));
  const stored = db.prepare('SELECT type FROM exam_questions WHERE exam_id=?').all(body.id).map((r) => r.type);
  assert.equal(stored.includes('true_false'), false, 'no true/false row is stored: ' + JSON.stringify(stored));
});

test('a topic that names no unit asks for every unit of the subject', () => {
  // The clause is guarded on the topic not naming a unit, so it is asserted on the prompt source
  // rather than on a generated draft: this harness has no curriculum reference rows to list.
  assert.match(source, /topicNamesUnit\(topic,\(parts\|\|\[\]\)\.map\(part=>part\.label\)\)/);
  assert.match(source, /لازم تغطي كل الأجزاء المذكورة فوق، وسؤال واحد على الأقل من كل جزء/);
  assert.match(source, /function topicNamesUnit\(topic, labels\)\{/);
});
