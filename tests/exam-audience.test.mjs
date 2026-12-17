// The Ministry publishes one paper per audience for the same subject and grade. The shipped
// philosophy spec carries all of them; a request that names an audience is built on that audience's
// paper, a request that names none keeps the general paper, and the one audience whose own Ministry
// paper is built on صواب/خطأ is refused instead of generated with its type swapped out.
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
    questions.push({ type: essay ? 'essay' : 'mcq', question_text: 'سؤال ' + aiCalls + '-' + i, options: essay ? undefined : ['أ', 'ب', 'ج', 'د'], correct_answer: essay ? undefined : 'أ', points: 1, unit: 'الفلسفة' });
  }
  return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ title: 'اختبار', questions }) } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
};

await call('bogus', 'GET', '/api/admin/platform/me');
try { db.exec('ALTER TABLE admin_sessions ADD COLUMN device_token_hash TEXT'); } catch {}
db.prepare(`INSERT INTO admin_users(id,username,password_hash,role) VALUES (2,'ta','x','teacher')`).run();
db.prepare(`INSERT INTO admin_sessions(admin_id,token_hash,expires_at,device_token_hash) VALUES (2,?,datetime('now','+1 day'),'dev2')`).run(await hash('TA'));
db.prepare(`INSERT INTO account_devices(account_type,account_id,device_token_hash,status) VALUES ('teacher',2,'dev2','approved')`).run();
db.exec(`INSERT INTO subjects(id,name,grade) VALUES (1,'الفلسفة والمنطق','${G1}')`);
db.exec(`INSERT INTO teacher_assignments(teacher_admin_id,grade,subject) VALUES (2,'${G1}','الفلسفة والمنطق')`);
db.exec(`CREATE TABLE IF NOT EXISTS exam_blueprints(id INTEGER PRIMARY KEY AUTOINCREMENT,subject_name TEXT NOT NULL,grade TEXT NOT NULL,system TEXT NOT NULL DEFAULT 'general',blueprint_type TEXT NOT NULL DEFAULT 'per_item',academic_year TEXT NOT NULL DEFAULT '2026-2027',spec_json TEXT,source_label TEXT,source_url TEXT,updated_at TEXT DEFAULT (datetime('now')),UNIQUE(subject_name,grade,academic_year,system))`);
db.exec(`CREATE TABLE IF NOT EXISTS exam_pair_status(id INTEGER PRIMARY KEY AUTOINCREMENT,subject_name TEXT NOT NULL,grade TEXT NOT NULL,academic_year TEXT NOT NULL DEFAULT '2026-2027',status TEXT NOT NULL DEFAULT 'not_published',reason TEXT NOT NULL DEFAULT '',evidence_count INTEGER NOT NULL DEFAULT 0,source_id TEXT,updated_at TEXT NOT NULL DEFAULT (datetime('now')),UNIQUE(subject_name,grade,academic_year))`);

const generalPaper = {
  duration_minutes: 90, questions: 4, items: 21, total_marks: 30,
  allowed_item_types: ['اختيار من متعدد (موضوعي)', 'مقال قصير'],
  sections: [
    { question: 1, unit: 'الفلسفة', type: 'اختيار من متعدد', items: 8, marks_per_item: 1, marks: 8 },
    { question: 2, unit: 'الفلسفة', type: 'مقال قصير', items: 3, marks: 7 },
    { question: 3, unit: 'المنطق', type: 'اختيار من متعدد', items: 7, marks_per_item: 1, marks: 7 },
    { question: 4, unit: 'المنطق', type: 'مقال قصير', items: 3, marks: 8 }
  ]
};
const spec = {
  schema: 'zm-academy/exam-spec@2', id: 'philosophy-logic_sec1_2026-2027_t1', version: '2.0.0',
  paper: generalPaper,
  audiences: [
    { key: 'general', ar: 'تعليم عام - مصر ومن على شاكلتهم', is_default: true, paper: generalPaper },
    { key: 'students_abroad', ar: 'أبناؤنا في الخارج', paper: { duration_minutes: 90, questions: 2, items: 10, total_marks: 20, allowed_item_types: ['اختيار من متعدد (موضوعي)'], sections: [{ question: 1, unit: 'الفلسفة', type: 'اختيار من متعدد', items: 5, marks_per_item: 2, marks: 10 }, { question: 2, unit: 'المنطق', type: 'اختيار من متعدد', items: 5, marks_per_item: 2, marks: 10 }] } },
    { key: 'inclusive_group1', ar: 'الطلاب المدمجون - المجموعة الأولى', paper: { duration_minutes: 90, questions: 4, items: 15, total_marks: 15, allowed_item_types: ['اختيار من متعدد (موضوعي)', 'صواب وخطأ (موضوعي)'], sections: [{ question: 1, unit: 'الفلسفة', type: 'اختيار من متعدد', items: 4, marks_per_item: 1, marks: 4 }, { question: 2, unit: 'الفلسفة', type: 'صواب وخطأ', items: 4, marks_per_item: 1, marks: 4 }, { question: 3, unit: 'المنطق', type: 'اختيار من متعدد', items: 4, marks_per_item: 1, marks: 4 }, { question: 4, unit: 'المنطق', type: 'صواب وخطأ', items: 3, marks_per_item: 1, marks: 3 }] } }
  ]
};
db.prepare(`INSERT INTO exam_blueprints(subject_name,grade,blueprint_type,spec_json) VALUES ('الفلسفة والمنطق','${G1}','per_item',?)`).run(JSON.stringify(spec));

const draft = (topic, count) => call('TA', 'POST', '/api/admin/platform/teacher-portal/exams/ai-draft', { subject_id: 1, topic, count });

test('a request that names an audience is built on that audience paper, and says so', async () => {
  const res = await draft('امتحان فلسفة ومنطق لأبناؤنا في الخارج', 10);
  const body = await res.json();
  assert.equal(res.status, 201, JSON.stringify(body));
  assert.equal(body.questions_count, 10);
  assert.match(body.message, /مواصفة فئة «أبناؤنا في الخارج»/);
  assert.match(body.message, /20 درجة/);
  const rows = db.prepare('SELECT points FROM exam_questions WHERE exam_id=? ORDER BY order_index').all(body.id);
  assert.equal(rows.length, 10);
  assert.deepEqual([...new Set(rows.map((r) => Number(r.points)))], [2], 'each item carries the abroad paper’s two marks');
});

test('a request that names no audience keeps the general paper', async () => {
  const res = await draft('امتحان فلسفة ومنطق للصف الأول الثانوي', 6);
  const body = await res.json();
  assert.equal(res.status, 201, JSON.stringify(body));
  assert.doesNotMatch(body.message, /مواصفة فئة/);
});

test('the inclusive paper that needs صواب/خطأ is refused, never generated with its type swapped', async () => {
  const before = aiCalls;
  const res = await draft('امتحان فلسفة للطلاب المدمجين', 15);
  const body = await res.json();
  assert.equal(res.status, 400, JSON.stringify(body));
  assert.match(body.error, /صواب وخطأ/);
  assert.match(body.error, /تعليم عام/);
  assert.equal(aiCalls, before, 'no question was written for a paper the app will not follow');
});

test('the shipped philosophy spec carries every published audience and the corrected slots', () => {
  const seedLine = source.slice(source.indexOf('const SEED_EXAM_BLUEPRINTS = ['), source.indexOf('];', source.indexOf('const SEED_EXAM_BLUEPRINTS = [')) + 2);
  const seed = JSON.parse(seedLine.slice('const SEED_EXAM_BLUEPRINTS = '.length, -1));
  const phil = seed.find((entry) => entry.subject_name === 'الفلسفة والمنطق' && entry.grade === G1);
  assert.ok(phil, 'the philosophy paper is shipped');
  assert.equal(phil.spec.version, '2.0.0');
  assert.deepEqual(phil.spec.audiences.map((a) => a.key), ['general', 'home_hospital_prison', 'inclusive_group1', 'inclusive_group2', 'inclusive_group3', 'students_abroad', 'blind']);
  const slots = phil.spec.paper.item_blueprint.map((slot) => Number(slot.slot));
  assert.deepEqual(slots, Array.from({ length: 21 }, (_, i) => i + 1), 'every slot appears once');
  assert.equal(phil.spec.paper.item_blueprint.reduce((sum, slot) => sum + Number(slot.marks), 0), 30);
  assert.match(phil.source_url, /elearnningcontent\.blob\.core\.windows\.net/, 'the source is the Ministry’s own copy');
  const openFields = phil.spec.open_fields.map((field) => field.status || '');
  assert.ok(openFields.every((status) => status.length > 0), 'an open field keeps its status instead of being filled');
});
