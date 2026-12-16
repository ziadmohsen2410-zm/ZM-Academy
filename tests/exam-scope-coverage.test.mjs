// The exam assistant always produces a draft: the curriculum link is advisory and reported in the
// response, never a refusal. Driven through the real worker with a stubbed provider.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const source = fs.readFileSync(new URL('../worker.js', import.meta.url), 'utf8');
const worker = (await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`)).default;
const helpers = await import(`data:text/javascript;base64,${Buffer.from(source + '\nexport { examNorm, examAsksWholeSyllabus, examRequiredUnits, examStructuredCoverage, examKeywordHint };\n').toString('base64')}`);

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
const G2 = 'الصف الثاني الثانوي';
const G3 = 'الصف الثالث الثانوي';
const PHILOSOPHY_UNIT = 'الوحدة الأولى: الفلسفة';
const LOGIC_UNIT = 'الوحدة الثانية: المنطق';
const ALGEBRA_UNIT = 'الوحدة الأولى: الجبر';
const GEOMETRY_UNIT = 'الوحدة الثانية: الهندسة';

const db = new DatabaseSync(':memory:');
db.exec(fs.readFileSync(new URL('../migrations/003_preview_legacy_core.sql', import.meta.url), 'utf8'));
db.exec(fs.readFileSync(new URL('../migrations/004_teacher_assignments.sql', import.meta.url), 'utf8'));
const env = { DB: d1(db), AI_API_KEY: 'test-key', AI_API_URL: 'https://ai.example/v1/chat/completions' };
const ctx = { waitUntil() {} };
const call = (token, method, path, body) => worker.fetch(new Request('https://academy.example' + path, { method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }), env, ctx);

await call('bogus', 'GET', '/api/admin/platform/me');
try { db.exec('ALTER TABLE admin_sessions ADD COLUMN device_token_hash TEXT'); } catch {}
db.exec(`INSERT INTO admin_users(id,username,password_hash,role) VALUES (2,'ta','x','teacher'),(3,'tm','x','teacher'),(4,'ts','x','teacher'),(5,'tx','x','teacher')`);
for (const [id, tok] of [[2, 'TA'], [3, 'TM'], [4, 'TS'], [5, 'TX']]) {
  db.prepare(`INSERT INTO admin_sessions(admin_id,token_hash,expires_at,device_token_hash) VALUES (?,?,datetime('now','+1 day'),?)`).run(id, await hash(tok), 'dev' + id);
  db.prepare(`INSERT INTO account_devices(account_type,account_id,device_token_hash,status) VALUES ('teacher',?,?,'approved')`).run(id, 'dev' + id);
}
db.exec(`INSERT INTO subjects(id,name,grade) VALUES
  (7,'الكيمياء','${G1}'),
  (1,'الفلسفة والمنطق','${G1}'),(2,'الرياضيات','${G1}'),(3,'الفلسفة','${G1}'),(4,'المنطق','${G1}'),
  (5,'الرياضيات','${G2}'),(6,'الفلسفة والمنطق','${G3}')`);
db.exec(`INSERT INTO teacher_assignments(teacher_admin_id,grade,subject) VALUES
  (2,'${G1}','الفلسفة والمنطق'),(3,'${G1}','الرياضيات'),(4,'${G1}','الفلسفة'),(4,'${G1}','المنطق'),
  (5,'${G2}','الرياضيات'),(3,'${G1}','الكيمياء')`);
db.exec(`CREATE TABLE IF NOT EXISTS homepage_settings (id INTEGER PRIMARY KEY, published_json TEXT)`);
db.prepare('INSERT OR REPLACE INTO homepage_settings(id,published_json) VALUES (1,?)').run(JSON.stringify({
  officialReferences: [
    { id: 'phil-1', grade: G1, title: 'كتاب الفلسفة والمنطق', visible: true, units: [{ title: PHILOSOPHY_UNIT, topics: 'التفكير الإنساني؛ الفلسفة وطبيعة الموقف الفلسفي' }, { title: LOGIC_UNIT, topics: 'مبادئ المنطق (الحدود والقضايا)؛ الاستدلال (تعريفه وأنواعه)' }] },
    { id: 'math-1', grade: G1, title: 'كتاب الرياضيات', visible: true, units: [{ title: ALGEBRA_UNIT, topics: 'المعادلات والمتباينات' }, { title: GEOMETRY_UNIT, topics: 'التشابه والمثلثات' }] },
    { id: 'psych-2', grade: G2, title: 'كتاب علم النفس والاجتماع', visible: true, units: [{ title: 'الوحدة الأولى: أساسيات فهم علم النفس', topics: 'النشأة والتطور' }] }
  ]
}));

const q = (unit, text, type = 'mcq') => type === 'mcq'
  ? { type, question_text: text, options: ['أ', 'ب'], correct_answer: 'أ', points: 1, unit }
  : { type: 'essay', question_text: text, points: 2, unit };
const payload = (questions, title = 'اختبار') => JSON.stringify({ title, questions });

const philosophyOnly = payload([q(PHILOSOPHY_UNIT, 'سؤال في التفكير الفلسفي؟'), q(PHILOSOPHY_UNIT, 'اشرح الموقف الفلسفي.', 'essay')]);
const bothParts = payload([q(PHILOSOPHY_UNIT, 'سؤال في التفكير الفلسفي؟'), q(LOGIC_UNIT, 'اشرح الاستدلال وأنواعه.', 'essay'), q(LOGIC_UNIT, 'ما تعريف الحدود والقضايا؟')]);
const logicOnly = payload([q(LOGIC_UNIT, 'اشرح الاستدلال وأنواعه.', 'essay'), q(LOGIC_UNIT, 'ما تعريف الحدود والقضايا؟')]);
const undeclared = payload([{ type: 'mcq', question_text: 'سؤال في الفلسفة؟', options: ['أ', 'ب'], correct_answer: 'أ', points: 1 }, { type: 'essay', question_text: 'اشرح المنطق.', points: 2 }]);
const inventedUnit = payload([q('الوحدة السابعة: الأخلاق', 'سؤال؟'), q(PHILOSOPHY_UNIT, 'اشرح.', 'essay')]);
const mathDraft = payload([q(ALGEBRA_UNIT, 'حل المعادلة؟'), q(GEOMETRY_UNIT, 'اشرح التشابه.', 'essay')]);
const philosophyForMath = payload([q(PHILOSOPHY_UNIT, 'سؤال فلسفي؟'), q(LOGIC_UNIT, 'اشرح الاستدلال.', 'essay')]);

const realFetch = globalThis.fetch;
let replies = [];
let calls = 0;
globalThis.fetch = async (url, init = {}) => {
  if (!String(url).includes('ai.example')) return realFetch(url, init);
  calls += 1;
  const content = replies.shift() || philosophyOnly;
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
};
const draft = (token, subjectId, topic = 'المنهج كله') => call(token, 'POST', '/api/admin/platform/teacher-portal/exams/ai-draft', { subject_id: subjectId, topic, count: 6 });
const exams = () => db.prepare('SELECT COUNT(*) AS c FROM exams').get().c;

test('a whole-syllabus request is detected, a narrow topic is not', () => {
  assert.equal(helpers.examAsksWholeSyllabus('المنهج كله'), true);
  assert.equal(helpers.examAsksWholeSyllabus('عايز امتحان شامل'), true);
  assert.equal(helpers.examAsksWholeSyllabus('الاستدلال'), false);
});

test('a narrow topic only requires the units it names', () => {
  const units = [{ label: PHILOSOPHY_UNIT, topics: 'التفكير الإنساني' }, { label: LOGIC_UNIT, topics: 'الاستدلال' }];
  const narrow = helpers.examRequiredUnits('الاستدلال', units);
  assert.equal(narrow.whole, false);
  assert.deepEqual(narrow.required.map((u) => u.label), [LOGIC_UNIT]);
  const whole = helpers.examRequiredUnits('المنهج كله', units);
  assert.deepEqual(whole.required.map((u) => u.label), [PHILOSOPHY_UNIT, LOGIC_UNIT]);
});


test('a teacher can always generate a draft, whatever the subject resolves to', async () => {
  // Chemistry has no reference in this grade, and the draft must still be produced.
  calls = 0; replies = [philosophyForMath];
  const res = await draft('TM', 7);
  const body = await res.json();
  assert.equal(res.status, 201, JSON.stringify(body));
  assert.equal(typeof body.coverage_warning, 'string');
  assert.match(body.coverage_warning, /مرجع الوزارة/);
  assert.equal(calls, 1, 'the model is called');
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM exams').get().c > 0, true, 'the draft is saved');
});

test('a subject the curriculum covers is linked, and a half-covered draft only warns', async () => {
  calls = 0; replies = [philosophyOnly, philosophyOnly];
  const before = db.prepare('SELECT COUNT(*) AS c FROM exams').get().c;
  const res = await draft('TA', 1);
  const body = await res.json();
  assert.equal(res.status, 201, JSON.stringify(body));
  assert.deepEqual(body.references, ['كتاب الفلسفة والمنطق']);
  assert.equal(body.coverage.some((c) => c.covered === false), true);
  assert.match(body.coverage_warning || '', /مش مغطية/);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM exams').get().c, before + 1, 'the draft is saved, not refused');
});
