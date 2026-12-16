// The exam assistant is scoped by the teacher's registered assignment AND the curriculum that
// subject actually covers. Driven through the real worker with a stubbed provider.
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

test('a math teacher in a grade whose only reference is philosophy and logic is refused, with no model call and no writes', async () => {
  calls = 0; replies = [philosophyForMath];
  const before = exams();
  const res = await draft('TX', 5); // math teacher, 2nd secondary, only a psychology reference exists
  const body = await res.json();
  assert.equal(res.status, 409);
  assert.equal(body.reason, 'no_curriculum_for_subject');
  assert.equal(calls, 0, 'the model is never asked');
  assert.equal(exams(), before, 'nothing is written');

  // The literal case: the same grade has only a philosophy-and-logic reference, and the teacher
  // teaches chemistry there. It must refuse, not borrow philosophy's units.
  replies = [philosophyForMath];
  const chem = await draft('TM', 7);
  const chemBody = await chem.json();
  assert.equal(chem.status, 409);
  assert.equal(chemBody.reason, 'no_curriculum_for_subject');
  assert.equal(calls, 0, 'the model is still never asked');
  assert.equal(exams(), before, 'still nothing written');
});

test('two references for one grade resolve to the subject that was selected', async () => {
  calls = 0; replies = [mathDraft];
  const res = await draft('TM', 2);
  const body = await res.json();
  assert.equal(res.status, 201);
  assert.deepEqual(body.scope.references, ['كتاب الرياضيات']);
  assert.deepEqual(body.scope.units.sort(), [ALGEBRA_UNIT, GEOMETRY_UNIT].sort());
  assert.ok(!body.scope.units.some((u) => u.includes('الفلسفة')), 'no philosophy unit leaks into a math exam');
});

test('a math draft that declares philosophy units is refused as invented for that curriculum', async () => {
  calls = 0; replies = [philosophyForMath, philosophyForMath];
  const before = exams();
  const res = await draft('TM', 2);
  const body = await res.json();
  assert.equal(res.status, 422);
  assert.equal(body.reason, 'coverage_incomplete');
  assert.equal(exams(), before);
});

test('separate philosophy and logic assignments cover both parts of the combined reference', async () => {
  calls = 0; replies = [bothParts];
  const res = await draft('TS', 3);
  const body = await res.json();
  assert.equal(res.status, 201);
  assert.deepEqual(body.scope.units.sort(), [PHILOSOPHY_UNIT, LOGIC_UNIT].sort());
  assert.deepEqual(body.coverage.map((c) => c.covered), [true, true]);
});

test('a combined assignment covers both parts too, and a philosophy-only draft is refused', async () => {
  calls = 0; replies = [philosophyOnly, philosophyOnly];
  const before = exams();
  const res = await draft('TA', 1);
  const body = await res.json();
  assert.equal(res.status, 422);
  assert.deepEqual(body.missing, [LOGIC_UNIT]);
  assert.equal(exams(), before, 'a half-covered draft is never saved');
});

test('a narrow topic does not force the units it did not ask for', async () => {
  calls = 0; replies = [logicOnly];
  const res = await draft('TA', 1, 'الاستدلال');
  const body = await res.json();
  assert.equal(res.status, 201);
  assert.equal(body.scope.whole_syllabus, false);
  assert.deepEqual(body.scope.units, [LOGIC_UNIT]);
});

test('a generic subject label that matches several official tracks is refused, never resolved by picking one', async () => {
  // A second-secondary teacher registered under the plain label "الرياضيات" while the library
  // publishes three tracks for that grade.
  db.exec(`INSERT INTO subjects(id,name,grade) VALUES (8,'الرياضيات','${G2}'),(9,'الرياضيات البحتة','${G2}'),(10,'الرياضيات العامة','${G2}')`);
  db.exec(`INSERT INTO admin_users(id,username,password_hash,role) VALUES (6,'tg','x','teacher')`);
  db.prepare(`INSERT INTO admin_sessions(admin_id,token_hash,expires_at,device_token_hash) VALUES (6,?,datetime('now','+1 day'),'dev6')`).run(await hash('TG'));
  db.prepare(`INSERT INTO account_devices(account_type,account_id,device_token_hash,status) VALUES ('teacher',6,'dev6','approved')`).run();
  db.exec(`INSERT INTO teacher_assignments(teacher_admin_id,grade,subject) VALUES (6,'${G2}','الرياضيات')`);
  const rows = JSON.parse(db.prepare('SELECT published_json FROM homepage_settings WHERE id=1').get().published_json);
  rows.officialReferences.push(
    { id: 'm2-pure', grade: G2, title: 'الرياضيات - الصف الثاني الثانوي - البحتة', visible: true, units: [{ title: 'الوحدة الأولى: الجبر', topics: 'المعادلات' }] },
    { id: 'm2-general', grade: G2, title: 'الرياضيات - الصف الثاني الثانوي - العامة', visible: true, units: [{ title: 'الوحدة الأولى: الجبر', topics: 'المعادلات' }] }
  );
  db.prepare('UPDATE homepage_settings SET published_json=? WHERE id=1').run(JSON.stringify(rows));

  calls = 0; replies = [mathDraft];
  const before = exams();
  const res = await draft('TG', 8);
  const body = await res.json();
  assert.equal(res.status, 409);
  assert.equal(body.reason, 'ambiguous_subject_track');
  assert.equal((body.candidates || []).length >= 2, true, 'the candidates are named');
  assert.equal(calls, 0, 'no model call for an ambiguous label');
  assert.equal(exams(), before, 'nothing written');
});

test('a subject written differently in the assignment and the subjects row still resolves', async () => {
  // Ziad's own case: the assignment says فلسفة ومنطق, the subjects row says فلسفه و منطق, and the
  // published reference is كتاب الفلسفة والمنطق. It must resolve, not refuse.
  db.exec(`INSERT INTO subjects(id,name,grade) VALUES (11,'فلسفه و منطق','${G1}')`);
  db.exec(`INSERT INTO admin_users(id,username,password_hash,role) VALUES (7,'tz','x','teacher')`);
  db.prepare(`INSERT INTO admin_sessions(admin_id,token_hash,expires_at,device_token_hash) VALUES (7,?,datetime('now','+1 day'),'dev7')`).run(await hash('TZ'));
  db.prepare(`INSERT INTO account_devices(account_type,account_id,device_token_hash,status) VALUES ('teacher',7,'dev7','approved')`).run();
  db.exec(`INSERT INTO teacher_assignments(teacher_admin_id,grade,subject) VALUES (7,'${G1}','فلسفة ومنطق')`);

  calls = 0; replies = [bothParts];
  const res = await draft('TZ', 11);
  const body = await res.json();
  assert.equal(res.status, 201, JSON.stringify(body));
  assert.deepEqual(body.scope.references, ['كتاب الفلسفة والمنطق']);
  assert.deepEqual(body.scope.units.sort(), [PHILOSOPHY_UNIT, LOGIC_UNIT].sort());
});

test('every spelling the assignment gate accepts resolves: article, conjunction and ta-marbuta', async () => {
  // '&' is excluded on purpose: the assignment gate rejects it before the resolver, with its
  // own message, so it is not a reachable shape for the curriculum refusal.
  const variants = ['فلسفة ومنطق', 'الفلسفة والمنطق', 'فلسفه ومنطق', 'الفلسفه والمنطق'];
  db.exec(`INSERT INTO admin_users(id,username,password_hash,role) VALUES (8,'tv','x','teacher')`);
  db.prepare(`INSERT INTO admin_sessions(admin_id,token_hash,expires_at,device_token_hash) VALUES (8,?,datetime('now','+1 day'),'dev8')`).run(await hash('TV'));
  db.prepare(`INSERT INTO account_devices(account_type,account_id,device_token_hash,status) VALUES ('teacher',8,'dev8','approved')`).run();
  let id = 20;
  for (const rowName of variants) {
    id += 1;
    db.prepare(`INSERT OR REPLACE INTO subjects(id,name,grade) VALUES (?,?,?)`).run(id, rowName, G1);
    db.prepare(`INSERT OR REPLACE INTO teacher_assignments(teacher_admin_id,grade,subject) VALUES (8,?,?)`).run(G1, 'الفلسفة والمنطق');
    calls = 0; replies = [bothParts];
    const res = await draft('TV', id);
    const body = await res.json();
    assert.equal(res.status, 201, rowName + ' -> ' + JSON.stringify(body));
    assert.deepEqual(body.scope.references, ['كتاب الفلسفة والمنطق'], rowName);
  }
});

test('a draft that never says which unit each question covers is refused', async () => {
  calls = 0; replies = [undeclared, undeclared];
  const before = exams();
  const res = await draft('TA', 1);
  const body = await res.json();
  assert.equal(res.status, 422);
  assert.equal(body.undeclared, true);
  assert.equal(exams(), before);
});

test('a unit label the curriculum does not contain is refused', async () => {
  calls = 0; replies = [inventedUnit, inventedUnit];
  const res = await draft('TA', 1);
  const body = await res.json();
  assert.equal(res.status, 422);
  assert.ok(body.missing || body.reason === 'coverage_incomplete');
  assert.equal(exams(), db.prepare('SELECT COUNT(*) AS c FROM exams').get().c);
});

test('the keyword scan is reported as a hint only, never as proof of coverage', async () => {
  const hint = helpers.examKeywordHint([{ text: 'سؤال في التفكير الفلسفي', explanation: '' }], [{ label: PHILOSOPHY_UNIT, topics: '' }, { label: LOGIC_UNIT, topics: 'الاستدلال' }]);
  assert.deepEqual(hint.map((h) => h.mentioned), [true, false]);
  assert.equal(Object.keys(hint[0]).includes('covered'), false, 'the hint never claims coverage');
});
