// Three tiers, in order: the Ministry paper, then the book's units and chapters, then the plain
// unverified label. A pass/fail subject keeps its own shape, a book whose map could not be read says
// so, and a pair the subject is not taught in does not generate at all.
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
const env = { DB: d1(db), AI_API_KEY: 'k', AI_API_URL: 'https://ai.example/v1/chat/completions' };
const ctx = { waitUntil() {} };
const call = (token, method, path, body) => worker.fetch(new Request('https://academy.example' + path, {
  method,
  headers: { Authorization: 'Bearer ' + token, Origin: 'https://academy.example', 'Content-Type': 'application/json' },
  body: body ? JSON.stringify(body) : undefined,
}), env, ctx);

const realFetch = globalThis.fetch;
let aiCalls = 0;
globalThis.fetch = async (url, init = {}) => {
  if (!String(url).includes('ai.example')) return realFetch(url, init);
  aiCalls += 1;
  const prompt = String(JSON.parse(init.body || '{}')?.messages?.map((m) => m.content).join(' ') || '');
  const forced = /مقال قصير فقط/.test(prompt) ? 'essay' : /اختيار من متعدد فقط/.test(prompt) ? 'mcq' : '';
  const questions = [];
  for (let i = 0; i < 6; i += 1) {
    const essay = forced ? forced === 'essay' : i === 0;
    questions.push({ type: essay ? 'essay' : 'mcq', question_text: 'سؤال ' + aiCalls + '-' + i, options: essay ? undefined : ['أ', 'ب', 'ج', 'د'], correct_answer: essay ? undefined : 'أ', points: 1, unit: 'وحدة' });
  }
  return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ title: 'اختبار', questions }) } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
};

await call('bogus', 'GET', '/api/admin/platform/me');
try { db.exec('ALTER TABLE admin_sessions ADD COLUMN device_token_hash TEXT'); } catch {}
db.prepare(`INSERT INTO admin_users(id,username,password_hash,role) VALUES (2,'ta','x','teacher')`).run();
db.prepare(`INSERT INTO admin_sessions(admin_id,token_hash,expires_at,device_token_hash) VALUES (2,?,datetime('now','+1 day'),'dev2')`).run(await hash('TA'));
db.prepare(`INSERT INTO account_devices(account_type,account_id,device_token_hash,status) VALUES ('teacher',2,'dev2','approved')`).run();
db.exec(`INSERT INTO subjects(id,name,grade) VALUES (1,'اللغة الألمانية','${G1}'),(2,'المهارات المهنية','${G1}'),(3,'التربية الفنية','${G1}')`);
db.exec(`INSERT INTO teacher_assignments(teacher_admin_id,grade,subject) VALUES (2,'${G1}','اللغة الألمانية'),(2,'${G1}','المهارات المهنية'),(2,'${G1}','التربية الفنية')`);
db.exec(`CREATE TABLE IF NOT EXISTS exam_blueprints(id INTEGER PRIMARY KEY AUTOINCREMENT,subject_name TEXT NOT NULL,grade TEXT NOT NULL,system TEXT NOT NULL DEFAULT 'general',blueprint_type TEXT NOT NULL DEFAULT 'per_item',academic_year TEXT NOT NULL DEFAULT '2026-2027',spec_json TEXT,source_label TEXT,source_url TEXT,updated_at TEXT DEFAULT (datetime('now')),UNIQUE(subject_name,grade,academic_year,system))`);
db.exec(`CREATE TABLE IF NOT EXISTS exam_pair_status(id INTEGER PRIMARY KEY AUTOINCREMENT,subject_name TEXT NOT NULL,grade TEXT NOT NULL,academic_year TEXT NOT NULL DEFAULT '2026-2027',status TEXT NOT NULL DEFAULT 'not_published',reason TEXT NOT NULL DEFAULT '',evidence_count INTEGER NOT NULL DEFAULT 0,source_id TEXT,updated_at TEXT NOT NULL DEFAULT (datetime('now')),UNIQUE(subject_name,grade,academic_year))`);

const draft = (subjectId, count) => call('TA', 'POST', '/api/admin/platform/teacher-portal/exams/ai-draft', { subject_id: subjectId, topic: 'المنهج كله', count });

test('a pair with a book and no paper builds from the book and names it', async () => {
  const spec = { blueprint_type: 'book_structure', textbook: { title: 'علم النفس والاجتماع - الصف الثالث الثانوي', edition_note: 'كتاب قديم معاد استخدامه' }, textbook_structure: { units: [{ name: 'أ' }, { name: 'ب' }], totals: { units: 2, chapters: 21 } } };
  db.prepare(`INSERT INTO exam_blueprints(subject_name,grade,blueprint_type,spec_json) VALUES ('اللغة الألمانية','${G1}','book_structure',?)`).run(JSON.stringify(spec));
  const res = await draft(1, 5);
  const body = await res.json();
  assert.equal(res.status, 201, JSON.stringify(body));
  assert.match(body.message, /مفيش ورقة وزارية منشورة/);
  assert.match(body.message, /كتاب «علم النفس والاجتماع - الصف الثالث الثانوي»/);
  assert.match(body.message, /2 وحدة و21 باب/);
  assert.match(body.message, /كتاب قديم معاد استخدامه/);
});

test('a pass/fail subject is never shaped as a 30-mark paper', async () => {
  const spec = { blueprint_type: 'pass_fail', what_a_paper_should_look_like: { shape: { total_marks: 50, pass_mark: 25, duration_minutes: 90, question_count: 25 } } };
  db.prepare(`INSERT INTO exam_blueprints(subject_name,grade,blueprint_type,spec_json) VALUES ('المهارات المهنية','${G1}','pass_fail',?)`).run(JSON.stringify(spec));
  const res = await draft(2, 5);
  const body = await res.json();
  assert.equal(res.status, 201, JSON.stringify(body));
  assert.match(body.message, /نجاح ورسوب/);
  assert.match(body.message, /مش بتضاف للمجموع/);
  assert.match(body.message, /50 درجة/);
});

test('a book whose map could not be read says so instead of inventing a chapter order', async () => {
  const spec = { blueprint_type: 'book_structure', textbook: { title: 'الجغرافيا' }, textbook_structure: { status: 'غير مقروء آليًا (كتاب مسح ضوئي)', units: [{ name: 'أ' }] } };
  db.prepare(`INSERT INTO exam_blueprints(subject_name,grade,blueprint_type,spec_json) VALUES ('التربية الفنية','${G1}','book_structure',?)`).run(JSON.stringify(spec));
  const res = await draft(3, 5);
  const body = await res.json();
  assert.equal(res.status, 201, JSON.stringify(body));
  assert.match(body.message, /مش مقروء آليًا/);
  assert.match(body.message, /ترتيب الأبواب مش مضمون/);
});

test('a pair the subject is not taught in refuses instead of drafting', async () => {
  db.exec(`INSERT INTO exam_pair_status(subject_name,grade,status,reason) VALUES ('الفيزياء','${G1}','not_taught','المادة مش مقررة على الصف ده')`);
  db.exec(`INSERT INTO subjects(id,name,grade) VALUES (4,'الفيزياء','${G1}')`);
  db.exec(`INSERT INTO teacher_assignments(teacher_admin_id,grade,subject) VALUES (2,'${G1}','الفيزياء')`);
  const res = await draft(4, 5);
  const body = await res.json();
  assert.equal(res.status, 400, JSON.stringify(body));
  assert.match(body.error, /مش مقررة/);
});

test('a marks conflict inside the specification gets its own sentence', async () => {
  const spec = { blueprint_type: 'per_item', paper: { total_marks: 40, final_marks: 20, marks_note: 'تقسم 40÷2=20', sections: [{ question: 1, type: 'اختيار من متعدد', items: 2, marks: 4 }] }, open_fields: ['عدد الأسئلة الكلي'] };
  db.prepare(`INSERT INTO exam_blueprints(subject_name,grade,blueprint_type,spec_json) VALUES ('الدراسات الاجتماعية','الصف الثالث الإعدادي','per_item',?)`).run(JSON.stringify(spec));
  db.exec(`INSERT INTO subjects(id,name,grade) VALUES (9,'الدراسات الاجتماعية','الصف الثالث الإعدادي')`);
  db.exec(`INSERT INTO teacher_assignments(teacher_admin_id,grade,subject) VALUES (2,'الصف الثالث الإعدادي','الدراسات الاجتماعية')`);
  const res = await draft(9, 5);
  const body = await res.json();
  assert.equal(res.status, 201, JSON.stringify(body));
  assert.match(body.message, /المواصفة نفسها فيها تعارض: الجدول بيقول ٤٠ درجة والنص بيقول ٢٠\. راجعها قبل النشر\./);
  assert.match(body.message, /المسودة بتحسب على ٤٠ زي الجدول/);
});

test('an open field written as an object never prints as [object Object]', async () => {
  const spec = { blueprint_type: 'aggregate', paper: { total_marks: 30, items: 10 }, open_fields: [{ question: 'عدد الأسئلة الكلي بالضبط' }, { text: 'هل الدرجة تدخل المجموع' }] };
  db.prepare(`INSERT INTO exam_blueprints(subject_name,grade,blueprint_type,spec_json) VALUES ('التربية الفنية','الصف الثاني الإعدادي','aggregate',?)`).run(JSON.stringify(spec));
  db.exec(`INSERT INTO subjects(id,name,grade) VALUES (10,'التربية الفنية','الصف الثاني الإعدادي')`);
  // A fresh teacher: the draft route allows five an hour per account, and the cases above spent them.
  db.prepare(`INSERT INTO admin_users(id,username,password_hash,role) VALUES (3,'tb','x','teacher')`).run();
  db.prepare(`INSERT INTO admin_sessions(admin_id,token_hash,expires_at,device_token_hash) VALUES (3,?,datetime('now','+1 day'),'dev3')`).run(await hash('TB'));
  db.prepare(`INSERT INTO account_devices(account_type,account_id,device_token_hash,status) VALUES ('teacher',3,'dev3','approved')`).run();
  db.exec(`INSERT INTO teacher_assignments(teacher_admin_id,grade,subject) VALUES (3,'الصف الثاني الإعدادي','التربية الفنية')`);
  const res = await call('TB', 'POST', '/api/admin/platform/teacher-portal/exams/ai-draft', { subject_id: 10, topic: 'المنهج كله', count: 5 });
  const body = await res.json();
  assert.equal(res.status, 201, JSON.stringify(body));
  assert.doesNotMatch(body.message, /\[object Object\]/);
  assert.match(body.message, /عدد الأسئلة الكلي بالضبط/);
});

test('a paper whose total could not be read says so instead of assuming 30 or 24', async () => {
  const spec = { blueprint_type: 'per_item', paper: { total_marks: 'غير مقروء (درجات جزئية كسرية 0.25 و0.5)', items: null, duration_minutes: 90, sections: [{ question: 1, type: 'اختيار إجابة', items: 4, marks: 2 }] }, open_fields: [] };
  db.prepare(`INSERT INTO exam_blueprints(subject_name,grade,blueprint_type,spec_json) VALUES ('الحاسب الآلي','الصف الثالث الإعدادي','per_item',?)`).run(JSON.stringify(spec));
  db.exec(`INSERT INTO subjects(id,name,grade) VALUES (11,'الحاسب الآلي','الصف الثالث الإعدادي')`);
  db.prepare(`INSERT INTO admin_users(id,username,password_hash,role) VALUES (4,'tc','x','teacher')`).run();
  db.prepare(`INSERT INTO admin_sessions(admin_id,token_hash,expires_at,device_token_hash) VALUES (4,?,datetime('now','+1 day'),'dev4')`).run(await hash('TC'));
  db.prepare(`INSERT INTO account_devices(account_type,account_id,device_token_hash,status) VALUES ('teacher',4,'dev4','approved')`).run();
  db.exec(`INSERT INTO teacher_assignments(teacher_admin_id,grade,subject) VALUES (4,'الصف الثالث الإعدادي','الحاسب الآلي')`);
  const res = await call('TC', 'POST', '/api/admin/platform/teacher-portal/exams/ai-draft', { subject_id: 11, topic: 'المنهج كله', count: 5 });
  const body = await res.json();
  assert.equal(res.status, 201, JSON.stringify(body));
  assert.match(body.message, /مجموع الدرجات مش مقروء/);
  assert.match(body.message, /مش هفترض ٣٠ ولا ٢٤/);
});

test('a book-tier draft claims no cognitive levels, and a one-chapter book reads fine', async () => {
  const spec = { blueprint_type: 'book_structure', textbook: { title: 'الكمبيوتر - أولى إعدادي' }, textbook_structure: { total_pages: 109, units: [{ unit: 'الفصل الأول: البرامج والتطبيقات الرقمية', starts_page: 5, lessons: [{ lesson: 'التكنولوجيا الخضراء', page: 5 }, { lesson: 'التحول الرقمي', page: 11 }] }] } };
  db.prepare(`INSERT INTO exam_blueprints(subject_name,grade,blueprint_type,spec_json) VALUES ('مهارات رقمية','الصف الأول الإعدادي','book_structure',?)`).run(JSON.stringify(spec));
  db.exec(`INSERT INTO subjects(id,name,grade) VALUES (12,'مهارات رقمية','الصف الأول الإعدادي')`);
  db.prepare(`INSERT INTO admin_users(id,username,password_hash,role) VALUES (5,'td','x','teacher')`).run();
  db.prepare(`INSERT INTO admin_sessions(admin_id,token_hash,expires_at,device_token_hash) VALUES (5,?,datetime('now','+1 day'),'dev5')`).run(await hash('TD'));
  db.prepare(`INSERT INTO account_devices(account_type,account_id,device_token_hash,status) VALUES ('teacher',5,'dev5','approved')`).run();
  db.exec(`INSERT INTO teacher_assignments(teacher_admin_id,grade,subject) VALUES (5,'الصف الأول الإعدادي','مهارات رقمية')`);
  const res = await call('TD', 'POST', '/api/admin/platform/teacher-portal/exams/ai-draft', { subject_id: 12, topic: 'المنهج كله', count: 5 });
  const body = await res.json();
  assert.equal(res.status, 201, JSON.stringify(body));
  assert.match(body.message, /الكتاب ترتيب محتوى بس/);
  assert.match(body.message, /مش بتدّعي توزيع مستويات/);
  assert.match(body.message, /الكتاب فصل واحد/);
  assert.doesNotMatch(body.message, /مستويات عليا|تذكر \d/);
});

test('a paper whose questions have two parts builds four objective and four essay items', async () => {
  const spec = { blueprint_type: 'aggregate', paper: { total_marks: 30, duration_minutes: 90, questions: 4, structure: { questions: 4, pattern: 'كل سؤال من شقين: (أ) موضوعي و(ب) مقال' }, cognitive_split_by_marks: 'مطبوع لكل وحدة (الأعمدة غير مقروءة بالكامل)' } };
  db.prepare(`INSERT INTO exam_blueprints(subject_name,grade,blueprint_type,spec_json) VALUES ('الدراسات الاجتماعية','الصف الرابع الابتدائي','aggregate',?)`).run(JSON.stringify(spec));
  db.exec(`INSERT INTO subjects(id,name,grade) VALUES (13,'الدراسات الاجتماعية','الصف الرابع الابتدائي')`);
  db.prepare(`INSERT INTO admin_users(id,username,password_hash,role) VALUES (6,'te','x','teacher')`).run();
  db.prepare(`INSERT INTO admin_sessions(admin_id,token_hash,expires_at,device_token_hash) VALUES (6,?,datetime('now','+1 day'),'dev6')`).run(await hash('TE'));
  db.prepare(`INSERT INTO account_devices(account_type,account_id,device_token_hash,status) VALUES ('teacher',6,'dev6','approved')`).run();
  db.exec(`INSERT INTO teacher_assignments(teacher_admin_id,grade,subject) VALUES (6,'الصف الرابع الابتدائي','الدراسات الاجتماعية')`);
  const res = await call('TE', 'POST', '/api/admin/platform/teacher-portal/exams/ai-draft', { subject_id: 13, topic: 'المنهج كله', count: 8 });
  const body = await res.json();
  assert.equal(res.status, 201, JSON.stringify(body));
  const rows = db.prepare('SELECT type, COUNT(*) AS c FROM exam_questions WHERE exam_id=? GROUP BY type').all(body.id);
  const byType = Object.fromEntries(rows.map(r => [r.type, r.c]));
  assert.equal(byType.mcq, 4, 'four objective parts: ' + JSON.stringify(byType));
  assert.equal(byType.essay, 4, 'four essay parts: ' + JSON.stringify(byType));
  assert.match(body.message, /التوزيع المعرفي في الوثيقة مش مقروء بالكامل/);
});

test('an unreadable duration is named, never assumed', async () => {
  const spec = { blueprint_type: 'aggregate', paper: { total_marks: 'غير مقروء', duration_minutes: 'غير مقروء', structure: { note: 'وحدتان لكل صف' } } };
  db.prepare(`INSERT INTO exam_blueprints(subject_name,grade,blueprint_type,spec_json) VALUES ('تكنولوجيا المعلومات','الصف الرابع الابتدائي','aggregate',?)`).run(JSON.stringify(spec));
  db.exec(`INSERT INTO subjects(id,name,grade) VALUES (14,'تكنولوجيا المعلومات','الصف الرابع الابتدائي')`);
  db.prepare(`INSERT INTO admin_users(id,username,password_hash,role) VALUES (7,'tf','x','teacher')`).run();
  db.prepare(`INSERT INTO admin_sessions(admin_id,token_hash,expires_at,device_token_hash) VALUES (7,?,datetime('now','+1 day'),'dev7')`).run(await hash('TF'));
  db.prepare(`INSERT INTO account_devices(account_type,account_id,device_token_hash,status) VALUES ('teacher',7,'dev7','approved')`).run();
  db.exec(`INSERT INTO teacher_assignments(teacher_admin_id,grade,subject) VALUES (7,'الصف الرابع الابتدائي','تكنولوجيا المعلومات')`);
  const res = await call('TF', 'POST', '/api/admin/platform/teacher-portal/exams/ai-draft', { subject_id: 14, topic: 'المنهج كله', count: 5 });
  const body = await res.json();
  assert.equal(res.status, 201, JSON.stringify(body));
  assert.match(body.message, /مجموع الدرجات مش مقروء/);
  assert.match(body.message, /مدة الورقة كمان مش مقروءة/);
});

test('book chapters the paper does not cover are excluded and named as unconfirmed', async () => {
  const spec = { blueprint_type: 'per_item', paper: { total_marks: 30, duration_minutes: 90, questions: 2, items: 11, sections: [{ question: 1, type: 'اختيار من متعدد', items: 4, marks: 12 }, { question: 2, type: 'مقال قصير', items: 2, marks: 18 }] }, scope: { units: [{ unit: 'الفصل الأول', marks: 12 }, { unit: 'الفصل الثاني', marks: 18 }] }, textbook_structure: { units: [{ unit: 'الفصل الأول: المواطنة' }, { unit: 'الفصل الثاني: حقوق الإنسان' }, { unit: 'الفصل الثالث: المرأة المصرية' }, { unit: 'الفصل الرابع: العمل التطوعي' }] } };
  db.prepare(`INSERT INTO exam_blueprints(subject_name,grade,blueprint_type,spec_json) VALUES ('المواطنة','الصف الثاني الثانوي','per_item',?)`).run(JSON.stringify(spec));
  db.exec(`INSERT INTO subjects(id,name,grade) VALUES (15,'المواطنة','الصف الثاني الثانوي')`);
  db.prepare(`INSERT INTO admin_users(id,username,password_hash,role) VALUES (8,'tg','x','teacher')`).run();
  db.prepare(`INSERT INTO admin_sessions(admin_id,token_hash,expires_at,device_token_hash) VALUES (8,?,datetime('now','+1 day'),'dev8')`).run(await hash('TG'));
  db.prepare(`INSERT INTO account_devices(account_type,account_id,device_token_hash,status) VALUES ('teacher',8,'dev8','approved')`).run();
  db.exec(`INSERT INTO teacher_assignments(teacher_admin_id,grade,subject) VALUES (8,'الصف الثاني الثانوي','المواطنة')`);
  const res = await call('TG', 'POST', '/api/admin/platform/teacher-portal/exams/ai-draft', { subject_id: 15, topic: 'المنهج كله', count: 6 });
  const body = await res.json();
  assert.equal(res.status, 201, JSON.stringify(body));
  assert.match(body.message, /باب برّه نطاق الورقة/);
  assert.match(body.message, /الفصل الثالث: المرأة المصرية/);
  assert.match(body.message, /لحد ما يتأكد النطاق/);
});

test('a book index that covers one term says so', async () => {
  const spec = { blueprint_type: 'book_structure', textbook: { title: 'التربية الدينية الإسلامية - أولى ثانوي' }, textbook_structure: { units: [{ unit: 'الوحدة الأولى', lessons: [{ lesson: 'درس', page: 28 }] }], note: 'الفهرس بيغطي الفصل الدراسي الأول فقط (الكتاب فيه الترمين)' } };
  db.prepare(`INSERT INTO exam_blueprints(subject_name,grade,blueprint_type,spec_json) VALUES ('التربية الدينية','الصف الأول الثانوي','book_structure',?)`).run(JSON.stringify(spec));
  db.exec(`INSERT INTO subjects(id,name,grade) VALUES (16,'التربية الدينية','الصف الأول الثانوي')`);
  db.prepare(`INSERT INTO admin_users(id,username,password_hash,role) VALUES (9,'th','x','teacher')`).run();
  db.prepare(`INSERT INTO admin_sessions(admin_id,token_hash,expires_at,device_token_hash) VALUES (9,?,datetime('now','+1 day'),'dev9')`).run(await hash('TH'));
  db.prepare(`INSERT INTO account_devices(account_type,account_id,device_token_hash,status) VALUES ('teacher',9,'dev9','approved')`).run();
  db.exec(`INSERT INTO teacher_assignments(teacher_admin_id,grade,subject) VALUES (9,'الصف الأول الثانوي','التربية الدينية')`);
  const res = await call('TH', 'POST', '/api/admin/platform/teacher-portal/exams/ai-draft', { subject_id: 16, topic: 'المنهج كله', count: 5 });
  const body = await res.json();
  assert.equal(res.status, 201, JSON.stringify(body));
  assert.match(body.message, /بيغطي الترم الأول بس/);
  assert.match(body.message, /الكتاب فيه الترمين/);
});

test('a primary paper printed on 30 and scaled to 60 is described, not called a conflict', async () => {
  const spec = { blueprint_type: 'aggregate', paper: { total_marks: 60, marks_printed: 30, total_marks_note: 'تصحح الورقة من (30) ثم تضرب في (2)', duration_minutes: 90, cognitive_percent: { 'تذكر': 50, 'فهم': 30 } } };
  db.prepare(`INSERT INTO exam_blueprints(subject_name,grade,blueprint_type,spec_json) VALUES ('التربية الدينية','الصف الثالث الابتدائي','aggregate',?)`).run(JSON.stringify(spec));
  db.exec(`INSERT INTO subjects(id,name,grade) VALUES (17,'التربية الدينية','الصف الثالث الابتدائي')`);
  db.prepare(`INSERT INTO admin_users(id,username,password_hash,role) VALUES (10,'ti','x','teacher')`).run();
  db.prepare(`INSERT INTO admin_sessions(admin_id,token_hash,expires_at,device_token_hash) VALUES (10,?,datetime('now','+1 day'),'dev10')`).run(await hash('TI'));
  db.prepare(`INSERT INTO account_devices(account_type,account_id,device_token_hash,status) VALUES ('teacher',10,'dev10','approved')`).run();
  db.exec(`INSERT INTO teacher_assignments(teacher_admin_id,grade,subject) VALUES (10,'الصف الثالث الابتدائي','التربية الدينية')`);
  const res = await call('TI', 'POST', '/api/admin/platform/teacher-portal/exams/ai-draft', { subject_id: 17, topic: 'المنهج كله', count: 5 });
  const body = await res.json();
  assert.equal(res.status, 201, JSON.stringify(body));
  assert.match(body.message, /مطبوعة على ٣٠ درجة وبتتضاعف للنهائي ٦٠/);
  assert.doesNotMatch(body.message, /تعارض/);
});
