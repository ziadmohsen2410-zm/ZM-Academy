// A Ministry paper is a fact per (subject, grade), not something the model invents. The blueprint
// module holds it, the generator follows it when it exists, and a draft without one is labelled
// plainly in Arabic instead of looking official.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const worker = fs.readFileSync(new URL('../worker.js', import.meta.url), 'utf8');
const admin = fs.readFileSync(new URL('../admin.html', import.meta.url), 'utf8');

test('the blueprint store keeps one spec per subject, grade and year', () => {
  assert.match(worker, /CREATE TABLE IF NOT EXISTS exam_blueprints/);
  assert.match(worker, /UNIQUE\(subject_name,grade,academic_year,system\)/, 'grade 2 keeps its two systems apart');
  assert.match(worker, /blueprint_type TEXT NOT NULL DEFAULT 'per_item'/);
  assert.match(worker, /async function examBlueprintFor\(env, subjectName, grade, system\)/);
  assert.match(worker, /AND academic_year=\?/);
});

test('numbers come only from the Ministry seed, never from the module logic', () => {
  const logic = worker.slice(worker.indexOf('const EXAM_BLUEPRINT_FIELDS'), worker.indexOf('const SEED_EXAM_BLUEPRINTS'));
  assert.doesNotMatch(logic, /items\s*[:=]\s*\d+/, 'the module logic carries no item counts');
  assert.doesNotMatch(logic, /total_marks\s*[:=]\s*\d+/, 'nor marks totals');
  assert.match(worker, /const SEED_EXAM_BLUEPRINTS = \[\{"subject_name":"الفلسفة والمنطق","grade":"الصف الأول الثانوي"/, 'the shipped spec is the source of truth for its pair');
  assert.match(worker, /ON CONFLICT\(subject_name,grade,academic_year,system\) DO UPDATE SET blueprint_type=excluded\.blueprint_type,spec_json=excluded\.spec_json/);
});

test('both published papers are seeded, and an out-of-scope unit is labelled', () => {
  assert.match(worker, /"subject_name":"علم النفس والاجتماع","grade":"الصف الثاني الثانوي"/);
  assert.match(worker, /المطلوب من الوحدة \$\{asked\} وهي خارج نطاق جدول المواصفة/);
});

test('a request that departs from the official paper is named as a departure', () => {
  assert.match(worker, /function blueprintDeviation\(blueprint, askedCount, topic\)/);
  assert.match(worker, /مخالف لمواصفة الوزارة/);
  assert.match(worker, /والمواصفة بتقسم الدرجات على الوحدتين/);
});

test('the generator follows the blueprint when one exists', () => {
  assert.match(worker, /const blueprintBlock=examBlueprintPrompt\(blueprint, count, topic\);/);
  assert.match(worker, /\(blueprintBlock\?`\\n\$\{blueprintBlock\}`:''\)/);
  assert.match(worker, /async function generateExamQuestions\(env, subjectName, grade, topic, count, parts, blueprint, typePlan\)/);
  assert.match(worker, /await examBlueprintFor\(env, subject\.name, subject\.grade\)/);
});

test('a draft without a blueprint is labelled, and still generates', () => {
  assert.match(worker, /function blueprintNote\(subjectName, grade, blueprint, askedCount, topic\)/);
  assert.match(worker, /الوزارة لسه مانشرتش مواصفة ورقتها/);
  assert.match(worker, /مش مقررة على '/, 'a subject not taught in the grade says so instead');
  assert.match(worker, /المسودة متبنية على نظام ورقة الوزارة/);
  // The label is added to the note that already goes out with the draft, not as a refusal.
  assert.match(worker, /const note = \[blueprintNote\(subject\.name,subject\.grade,blueprint,count,topic\), (?:examAudienceNote\(blueprint\), )?capMessage/);
  assert.doesNotMatch(worker.slice(worker.indexOf("if (path==='/api/admin/platform/exams/ai-draft'"), worker.indexOf("if (path==='/api/admin/platform/exams/ai-draft'") + 2200), /return reply\(request,env,\{success:false,error:'مفيش نظام/, 'generation is not blocked');
});

test('the panel can list the pairs that still have no blueprint', () => {
  assert.match(worker, /path==='\/api\/admin\/platform\/exam-blueprints' && method==='GET'/);
  assert.match(worker, /const missing=pairs\.filter\(p=>!p\.has_blueprint\);/);
  assert.match(admin, /async function loadExamBlueprintCoverage\(\)\{/);
  assert.match(admin, /المواد اللي لسه من غير نظام امتحان وزارة/);
  assert.match(admin, /id="examBlueprintReload"/);
});

test('an aggregate paper distributes items instead of inventing per-item levels', () => {
  assert.match(worker, /function examBlueprintAggregatePrompt\(spec, paper, scope, askedCount\)/);
  assert.match(worker, /if\(blueprint\.blueprint_type==='aggregate'\) return examBlueprintAggregatePrompt/);
  assert.match(worker, /ممنوع تنسب سؤالًا لمستوى أو خانة في المواصفة/);
  assert.match(worker, /من غير تخصيص مستوى لكل سؤال/);
});

test('the pair status is seeded and distinguishes taught from not taught', () => {
  assert.match(worker, /const SEED_EXAM_PAIR_STATUS = \[/);
  assert.match(worker, /"subject":"الفلسفة والمنطق","grade":"الصف الثاني الثانوي","academic_year":"2026-2027","status":"not_taught"/);
  assert.match(worker, /"subject":"علم النفس والاجتماع","grade":"الصف الثالث الثانوي","academic_year":"2026-2027","status":"not_published"/);
  assert.match(worker, /CREATE TABLE IF NOT EXISTS exam_pair_status/);
});
