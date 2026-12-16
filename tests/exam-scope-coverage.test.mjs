// The exam assistant must cover the whole official curriculum of the selected grade, not the
// part the model felt like writing. Driven through the real worker with a stubbed provider.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const source = fs.readFileSync(new URL('../worker.js', import.meta.url), 'utf8');
const worker = (await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`)).default;
const helpers = await import(`data:text/javascript;base64,${Buffer.from(source + '\nexport { examNorm, examCoverageReport, examCurriculumParts };\n').toString('base64')}`);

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

const GRADE = 'الصف الأول الثانوي';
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
db.exec(`INSERT INTO subjects(id,name,grade) VALUES (1,'الفلسفة والمنطق','${GRADE}'),(2,'الفلسفة والمنطق','الصف الثالث الثانوي')`);
db.exec(`INSERT INTO teacher_assignments(teacher_admin_id,grade,subject) VALUES (2,'${GRADE}','الفلسفة والمنطق'),(2,'الصف الثالث الثانوي','الفلسفة والمنطق')`);

const philosophyOnly = JSON.stringify({ title: 'اختبار الفلسفة', questions: [
  { type: 'mcq', question_text: 'ما المقصود بالتفكير الإنساني؟', options: ['أ', 'ب', 'ج'], correct_answer: 'أ', points: 1 },
  { type: 'essay', question_text: 'اشرح طبيعة الموقف الفلسفي.', points: 2 },
  { type: 'mcq', question_text: 'أي مما يلي من خصائص التفكير الفلسفي؟', options: ['أ', 'ب'], correct_answer: 'ب', points: 1 }
]});
const bothParts = JSON.stringify({ title: 'اختبار الفلسفة والمنطق', questions: [
  { type: 'mcq', question_text: 'ما المقصود بالتفكير الفلسفي الإنساني؟', options: ['أ', 'ب'], correct_answer: 'أ', points: 1 },
  { type: 'essay', question_text: 'اشرح مبادئ المنطق والحدود والقضايا.', points: 2 },
  { type: 'mcq', question_text: 'ما تعريف الاستدلال وأنواعه؟', options: ['أ', 'ب'], correct_answer: 'ب', points: 1 }
]});
const bothNoEssay = JSON.stringify({ title: 'اختبار', questions: [
  { type: 'mcq', question_text: 'سؤال في الفلسفة والتفكير الإنساني؟', options: ['أ', 'ب'], correct_answer: 'أ', points: 1 },
  { type: 'mcq', question_text: 'سؤال في المنطق والاستدلال؟', options: ['أ', 'ب'], correct_answer: 'ب', points: 1 }
]});

const realFetch = globalThis.fetch;
let replies = [];
let promptSeen = '';
globalThis.fetch = async (url, init = {}) => {
  if (!String(url).includes('ai.example')) return realFetch(url, init);
  try { promptSeen = JSON.parse(init.body).messages.map((m) => m.content).join('\n'); } catch {}
  const content = replies.shift() || philosophyOnly;
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
};
const draft = (subjectId) => call('TA', 'POST', '/api/admin/platform/teacher-portal/exams/ai-draft', { subject_id: subjectId, topic: 'المنهج كله', count: 6 });
const draftCount = () => db.prepare('SELECT COUNT(*) AS c FROM exams').get().c;

test('the Arabic normaliser folds the variants a unit title and a question would differ in', () => {
  assert.equal(helpers.examNorm('الوحدة الأولى: الفلسفة'), helpers.examNorm('الوحده الاولي: الفلسفه'));
  assert.notEqual(helpers.examNorm('الفلسفة'), helpers.examNorm('المنطق'));
});

test('the coverage check names the part a one-sided draft left out', () => {
  const parsed = JSON.parse(philosophyOnly).questions.map((q) => ({ text: q.question_text, explanation: q.explanation || '' }));
  const report = helpers.examCoverageReport(parsed, [
    { label: 'الوحدة الأولى: الفلسفة', topics: '' },
    { label: 'الوحدة الثانية: المنطق', topics: '' }
  ]);
  assert.deepEqual(report.map((p) => p.covered), [true, false]);
});

test('a philosophy-only draft for a philosophy and logic grade is refused, not saved', async () => {
  replies = [philosophyOnly, philosophyOnly];
  const before = draftCount();
  const res = await draft(1);
  const body = await res.json();
  assert.equal(res.status, 422, 'a one-part draft is rejected');
  assert.match(body.error, /المنطق/);
  assert.deepEqual(body.missing, ['الوحدة الثانية: المنطق']);
  assert.equal(draftCount(), before, 'nothing is written when coverage is short');
  assert.match(promptSeen, /الوحدة الثانية: المنطق/, 'the prompt carries the full curriculum');
  assert.match(promptSeen, /المنهج كله/, 'the prompt carries the request');
});

test('a corrective retry that covers both parts is accepted with its coverage', async () => {
  replies = [philosophyOnly, bothParts];
  const res = await draft(1);
  const body = await res.json();
  assert.equal(res.status, 201);
  assert.equal(body.status, 'draft');
  assert.deepEqual(body.coverage.map((c) => c.covered), [true, true]);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM exams').get().c, 1);
  assert.ok(db.prepare("SELECT COUNT(*) AS c FROM exam_questions WHERE type='essay'").get().c >= 1, 'the essay survives');
});

test('a draft with no essay question is refused', async () => {
  replies = [bothNoEssay, bothNoEssay];
  const res = await draft(1);
  const body = await res.json();
  assert.equal(res.status, 422);
  assert.match(body.error, /مقالي/);
});

test('a unit whose title carries no subject word is judged by its topics, never blocked', () => {
  const questions = [{ text: 'اشرح البناء الاجتماعي والتنشئة والضبط الاجتماعي.', explanation: '' }];
  const report = helpers.examCoverageReport(questions, [
    { label: 'الوحدة الثانية', topics: 'البناء الاجتماعي، الجماعات والنظم، التغير، التنشئة والضبط الاجتماعي.' },
    { label: 'الوحدة الثالثة', topics: '' }
  ]);
  assert.equal(report[0].covered, true, 'a sociology unit is matched through its topics');
  assert.equal(report[1].unchecked, true, 'a unit with no words to match is not called missing');
});

test('a grade with no official reference is refused instead of guessed', async () => {
  replies = [bothParts];
  const res = await draft(2);
  const body = await res.json();
  assert.equal(res.status, 409);
  assert.match(body.error, /مفيش منهج رسمي/);
  assert.equal(replies.length, 1, 'the model is never asked to invent a curriculum');
});
