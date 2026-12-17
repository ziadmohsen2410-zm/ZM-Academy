// A requested question count is honoured: the draft is filled in chunks, and a model that
// under-delivers is reported to the teacher instead of silently returning fewer.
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
let perCall = 5;      // how many questions the fake model returns per request
let repeatSame = false; // when true the model keeps returning one identical question
let calls = 0;
globalThis.fetch = async (url, init = {}) => {
  if (!String(url).includes('ai.example')) return realFetch(url, init);
  calls += 1;
  const prompt = String(JSON.parse(init.body || '{}')?.messages?.map((m) => m.content).join(' ') || '');
  const forced = /مقال قصير فقط/.test(prompt) ? 'essay' : /اختيار من متعدد فقط/.test(prompt) ? 'mcq' : '';
  const asked = Number((prompt.match(/عدد الأسئلة: (\d+)/) || [])[1]) || perCall;
  const questions = [];
  const total = forced ? asked : perCall;
  for (let i = 0; i < total; i += 1) {
    const essay = forced ? forced === 'essay' : i % 4 === 0;
    questions.push({ type: essay ? 'essay' : 'mcq', question_text: repeatSame ? 'سؤال واحد متكرر في الفلسفة والمنطق؟' : 'سؤال رقم ' + calls + '-' + i + ' في الفلسفة والمنطق؟', options: essay ? undefined : ['أ', 'ب'], correct_answer: essay ? undefined : 'أ', points: 1, unit: 'الوحدة الأولى: الفلسفة' });
  }
  return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ title: 'اختبار', questions }) } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
};
let teacherSeq = 0;
async function freshTeacher() {
  teacherSeq += 1;
  const id = 100 + teacherSeq;
  const token = 'T' + id;
  db.prepare(`INSERT OR REPLACE INTO admin_users(id,username,password_hash,role) VALUES (?,?,'x','teacher')`).run(id, 't' + id);
  db.prepare(`INSERT OR REPLACE INTO admin_sessions(admin_id,token_hash,expires_at,device_token_hash) VALUES (?,?,datetime('now','+1 day'),?)`).run(id, await hash(token), 'dev' + id);
  db.prepare(`INSERT OR REPLACE INTO account_devices(account_type,account_id,device_token_hash,status) VALUES ('teacher',?,?,'approved')`).run(id, 'dev' + id);
  db.prepare(`INSERT OR REPLACE INTO teacher_assignments(teacher_admin_id,grade,subject) VALUES (?,?,'الفلسفة والمنطق')`).run(id, G1);
  return token;
}
const draft = async (count) => call(await freshTeacher(), 'POST', '/api/admin/platform/teacher-portal/exams/ai-draft', { subject_id: 1, topic: 'المنهج كله', count });
const savedQuestions = (id) => db.prepare('SELECT COUNT(*) AS c FROM exam_questions WHERE exam_id=?').get(id).c;

test('the draft follows the seeded Ministry paper for the pair', async () => {
  perCall = 5; calls = 0;
  const res = await draft(5);
  const body = await res.json();
  assert.equal(res.status, 201, JSON.stringify(body));
  assert.equal(body.blueprint && body.blueprint.has, true, 'the seeded paper is found for الفلسفة والمنطق — أولى ثانوي');
  assert.match(body.message, /متبنية على نظام ورقة الوزارة/);
  assert.match(body.message, /مخالف لمواصفة الوزارة/, 'a five-item request is named as a departure from the 21-item paper');
});

for (const wanted of [5, 30, 100, 140]) {
  test('a request for ' + wanted + ' questions delivers ' + wanted, async () => {
    perCall = 5; calls = 0;
    const res = await draft(wanted);
    const body = await res.json();
    assert.equal(res.status, 201, JSON.stringify(body));
    assert.equal(body.requested, wanted);
    assert.equal(body.delivered, wanted);
    assert.equal(body.short, false);
    assert.equal(body.questions_count, wanted);
    assert.equal(savedQuestions(body.id), wanted, 'all questions are stored, not just the last chunk');
  });
}

test('a count written in the topic line is used instead of the box', async () => {
  perCall = 5; calls = 0;
  const res = await call(await freshTeacher(), 'POST', '/api/admin/platform/teacher-portal/exams/ai-draft', { subject_id: 1, topic: 'الوحدة الأولى، ٣٠ سؤال', count: 5 });
  const body = await res.json();
  assert.equal(body.requested, 30, 'the Arabic-Indic number in the text wins');
  assert.equal(body.delivered, 30);
});

test('a request above the hard cap is filled to the cap and says so', async () => {
  perCall = 12; calls = 0;
  const res = await draft(250);
  const body = await res.json();
  assert.equal(body.asked, 250);
  assert.equal(body.capped, true);
  assert.equal(body.requested, 200);
  assert.equal(body.delivered, 200);
  assert.match(body.message, /الحد الأقصى/);
});

test('a model that stops adding new questions is reported instead of hidden', async () => {
  perCall = 1; repeatSame = true; calls = 0;
  const res = await draft(30);
  const body = await res.json();
  assert.equal(res.status, 201);
  assert.equal(body.requested, 30);
  assert.equal(body.delivered, body.questions_count);
  assert.equal(body.short, true);
  assert.match(body.message, /طلبت 30 سؤال/);
  repeatSame = false;
});

test('a spent hour frees itself instead of locking the teacher out', async () => {
  perCall = 5; calls = 0;
  const token = await freshTeacher();
  const post = () => call(token, 'POST', '/api/admin/platform/teacher-portal/exams/ai-draft', { subject_id: 1, topic: 'المنهج كله', count: 5 });
  for (let i = 0; i < 5; i += 1) assert.equal((await post()).status, 201);
  assert.equal((await post()).status, 429, 'the sixth draft in the hour is refused');
  const before = await (await call(token, 'GET', '/api/admin/platform/teacher-portal/exams/ai-draft/limit')).json();
  assert.equal(Number(before.remaining), 0);
  // The hour runs out. Nothing tries again, because the page disabled its own button on the reading
  // above: the reading itself has to say the window is free.
  db.prepare('UPDATE api_rate_limits SET window_start = window_start - 4000').run();
  const after = await (await call(token, 'GET', '/api/admin/platform/teacher-portal/exams/ai-draft/limit')).json();
  assert.equal(Number(after.remaining), 5, 'a window that has run out reads as free');
  assert.equal((await post()).status, 201, 'and the assistant drafts again');
});

test('the draft header is editable without regenerating anything', async () => {
  perCall = 5; calls = 0;
  const token = await freshTeacher();
  const created = await (await call(token, 'POST', '/api/admin/platform/teacher-portal/exams/ai-draft', { subject_id: 1, topic: 'المنهج كله', count: 5 })).json();
  const questionsBefore = savedQuestions(created.id);
  const res = await call(token, 'PUT', '/api/admin/platform/teacher-portal/exams/' + created.id, { title: 'امتحان الشهر', subject_id: 1, duration_minutes: 45 });
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  const row = db.prepare('SELECT title,duration_minutes,grade FROM exams WHERE id=?').get(created.id);
  assert.equal(row.title, 'امتحان الشهر', 'the name saves on the exam row');
  assert.equal(Number(row.duration_minutes), 45, 'the duration saves too');
  assert.equal(row.grade, G1, 'the grade follows the chosen subject');
  assert.equal(savedQuestions(created.id), questionsBefore, 'no question is regenerated or lost');
  db.prepare("UPDATE exams SET status='pending_review' WHERE id=?").run(created.id);
  const locked = await call(token, 'PUT', '/api/admin/platform/teacher-portal/exams/' + created.id, { title: 'بعد الإرسال', duration_minutes: 30 });
  assert.equal(locked.status, 409, 'a submitted exam is not editable');
});

test('the name the teacher states is the draft name, and his own split is obeyed', async () => {
  // Ziad's own sentence: the name after «واسم الاختبار» is the paper's name, and 25 + 5 is the split
  // he asked for, not the Ministry paper's ratio.
  perCall = 6; calls = 0;
  const topic = 'اعمل اختبار فلسفه ومنطق للصف الاول الثانوي من 30 سوال 25 اختيار متعدد و5 اسئله مقالي واسم الاختبار امتحان تجريبي للصف الاول الثانوي';
  const res = await call(await freshTeacher(), 'POST', '/api/admin/platform/teacher-portal/exams/ai-draft', { subject_id: 1, topic, count: 30 });
  const body = await res.json();
  assert.equal(res.status, 201, JSON.stringify(body));
  assert.equal(body.delivered, 30);
  const exam = db.prepare('SELECT title FROM exams WHERE id=?').get(body.id);
  assert.equal(exam.title, 'امتحان تجريبي للصف الاول الثانوي', 'the stated name is the title, not the sentence');
  const counts = db.prepare('SELECT type, COUNT(*) AS c FROM exam_questions WHERE exam_id=? GROUP BY type').all(body.id);
  const byType = Object.fromEntries(counts.map((row) => [row.type, Number(row.c)]));
  assert.equal(byType.mcq, 25, 'twenty-five objective questions');
  assert.equal(byType.essay, 5, 'five essays');
});

test('with no name stated the title is short, never the instruction', async () => {
  perCall = 5; calls = 0;
  const res = await draft(5);
  const body = await res.json();
  const exam = db.prepare('SELECT title FROM exams WHERE id=?').get(body.id);
  assert.ok(!/اعمل|\d+\s*(?:سؤال|سوال)/.test(exam.title), 'the instruction is not the title: ' + exam.title);
  assert.ok(exam.title.length <= 80, 'the title stays short: ' + exam.title);
});

test('a model that keeps repeating itself is shown what it already wrote, and the count still lands', async () => {
  // Live, the model pinned itself to the paper's own item count and returned the same five questions
  // in every batch: the loop saw no progress and the draft stopped at five. A stalled round now
  // carries the stems already written, so the next batch has to be new.
  perCall = 5; calls = 0;
  const wrapped = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    if (!String(url).includes('ai.example')) return wrapped(url, init);
    const prompt = JSON.parse(init.body).messages.map((m) => m.content).join('\n');
    if (/ممنوع تكرارها/.test(prompt)) return wrapped(url, init);
    const forced = /مقال قصير فقط/.test(prompt) ? 'essay' : /اختيار من متعدد فقط/.test(prompt) ? 'mcq' : '';
    const questions = [];
    for (let i = 0; i < 5; i += 1) {
      const essay = forced ? forced === 'essay' : i % 4 === 0;
      questions.push({ type: essay ? 'essay' : 'mcq', question_text: 'سؤال ثابت ' + i + ' تشير المقولة السابقة إلى…', options: essay ? undefined : ['أ', 'ب'], correct_answer: essay ? undefined : 'أ', points: 1 });
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ title: 'اختبار', questions }) } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  try {
    const res = await draft(30);
    const body = await res.json();
    assert.equal(res.status, 201, JSON.stringify(body));
    assert.equal(body.requested, 30);
    assert.equal(body.delivered, 30, 'the draft reaches the requested count once the model is told what exists');
    assert.equal(body.short, false);
  } finally { globalThis.fetch = wrapped; }
});

test('a count the teacher typed in the field wins over a number in the topic line', async () => {
  perCall = 5; calls = 0;
  const res = await call(await freshTeacher(), 'POST', '/api/admin/platform/teacher-portal/exams/ai-draft', { subject_id: 1, topic: 'الوحدة الأولى، ٥ أسئلة', count: 30, count_explicit: true });
  const body = await res.json();
  assert.equal(body.requested, 30, 'the field the teacher typed in is the number he asked for');
  assert.equal(body.delivered, 30);
});

test('the prompt carries the paper per-type item counts', async () => {
  perCall = 6; calls = 0;
  const seen = [];
  const wrapped = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).includes('ai.example')) seen.push(JSON.parse(init.body).messages.map((m) => m.content).join('\n'));
    return wrapped(url, init);
  };
  await draft(21);
  globalThis.fetch = wrapped;
  const prompt = seen.join('\n');
  assert.match(prompt, /عدد الجزئيات بكل نوع كما في الورقة/, 'the split is stated');
  assert.match(prompt, /اختيار من متعدد 15/, 'fifteen objective items');
  assert.match(prompt, /مقال قصير 6/, 'six essay items');
});

test('the prompt asks for the ministry question pattern', async () => {
  perCall = 2; calls = 0;
  const seen = [];
  const wrapped = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).includes('ai.example')) seen.push(JSON.parse(init.body).messages.map((m) => m.content).join('\n'));
    return wrapped(url, init);
  };
  await draft(2);
  globalThis.fetch = wrapped;
  const prompt = seen.join('\n');
  for (const phrase of ['تشير المقولة السابقة', 'تعكس المقولة السابقة', 'يعكس المثال السابق']) {
    assert.ok(prompt.includes(phrase), 'the prompt carries the ministry stem: ' + phrase);
  }
  assert.match(prompt, /أربعة/, 'options are four');
});

test('the token budget grows with the requested count', async () => {
  perCall = 5; calls = 0;
  const seen = [];
  const wrapped = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).includes('ai.example')) seen.push(JSON.parse(init.body).max_tokens);
    return wrapped(url, init);
  };
  await draft(30);
  globalThis.fetch = wrapped;
  // A big output budget made the provider answer slowly (32s for a four-character reply), so the
  // budget scales with the batch and stops at a ceiling the model answers quickly.
  assert.ok(Math.max(...seen) >= 1500, 'the budget scales with the batch: ' + JSON.stringify(seen));
  assert.ok(Math.max(...seen) <= 2200, 'and stays under the slow-request ceiling: ' + JSON.stringify(seen));
  assert.equal(seen.length >= 3, true, 'a 30-question request is filled in several chunks: ' + seen.length);
});

test('a 100-question draft is filled end to end and costs one rate-limit unit', async () => {
  perCall = 12; calls = 0;
  const token = await freshTeacher();
  const post = (count) => call(token, 'POST', '/api/admin/platform/teacher-portal/exams/ai-draft', { subject_id: 1, topic: 'المنهج كله', count });
  const first = await post(100);
  const body = await first.json();
  assert.equal(first.status, 201, JSON.stringify(body));
  assert.equal(body.delivered, 100);
  assert.ok(calls >= 9, 'a 100-question draft takes several model calls, not one: ' + calls);
  for (let i = 2; i <= 5; i += 1) {
    const again = await post(5);
    assert.equal(again.status, 201, 'draft ' + i + ' in the same hour is still allowed: one draft is one unit, not one unit per chunk');
  }
  const sixth = await post(5);
  assert.equal(sixth.status, 429, 'the hourly limit counts drafts, so the sixth draft in the hour is refused');
  perCall = 5;
});

test('the worked example is a whole draft, not a bare question', async () => {
  perCall = 2; calls = 0;
  const seen = [];
  const wrapped = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).includes('ai.example')) seen.push(JSON.parse(init.body).messages.map((m) => m.content).join('\n'));
    return wrapped(url, init);
  };
  await draft(2);
  globalThis.fetch = wrapped;
  const prompt = seen.join('\n');
  assert.ok(prompt.includes('مثال للشكل'), 'the prompt carries a worked example');
  assert.match(prompt, /"questions":\[\{"type":"mcq"/, 'the example is a full envelope with a questions array');
  assert.ok(prompt.includes('ممنوع تكرارهما'), 'the model is told not to copy the example');
});

test('a conformant request for the paper\'s 21 items carries no deviation label', async () => {
  perCall = 6; calls = 0;
  const res = await draft(21);
  const body = await res.json();
  assert.equal(res.status, 201, JSON.stringify(body));
  assert.equal(body.delivered, 21);
  assert.equal(body.blueprint.has, true);
  assert.match(body.message, /متبنية على نظام ورقة الوزارة/);
  assert.ok(!/مخالف لمواصفة الوزارة/.test(body.message), '21 items is the paper itself, not a departure');
  assert.equal(savedQuestions(body.id), 21);
  const marks = db.prepare('SELECT SUM(points) AS m FROM exam_questions WHERE exam_id=?').get(body.id).m;
  assert.equal(Number(marks), 30, 'the paper is worth 30 marks, not whatever the model added up');
  const duration = db.prepare('SELECT duration_minutes AS d FROM exams WHERE id=?').get(body.id).d;
  assert.equal(Number(duration), 90, 'the paper is 90 minutes');
  assert.equal(body.coverage_warning, null, 'both units are covered once each item takes its slot unit');
});

test('a crash while drafting answers in Arabic and names the stage', () => {
  const source = fs.readFileSync(new URL('../worker.js', import.meta.url), 'utf8');
  const start = source.indexOf("teacher-portal/exams/ai-draft' && method === 'POST'");
  const crashAt = source.indexOf('AI_DRAFT_CRASH', start);
  const block = source.slice(start, source.indexOf('}', source.indexOf('stage:aiStage', crashAt)) + 1);
  assert.match(block, /let aiStage='start'/);
  assert.match(block, /AI_DRAFT_CRASH/);
  assert.match(block, /حصل خطأ وأنا بجهز المسودة/);
  assert.ok(!/Internal server error/.test(block), 'the generic English error is not what a teacher sees');
});
