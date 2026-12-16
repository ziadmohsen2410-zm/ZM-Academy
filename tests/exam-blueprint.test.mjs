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
  assert.match(worker, /UNIQUE\(subject_name,grade,academic_year\)/);
  assert.match(worker, /async function examBlueprintFor\(env, subjectName, grade\)/);
  assert.match(worker, /AND academic_year=\?/);
});

test('no blueprint numbers are invented in code', () => {
  const block = worker.slice(worker.indexOf('const EXAM_BLUEPRINT_FIELDS'), worker.indexOf('async function examCurriculumFor'));
  assert.doesNotMatch(block, /total_questions\s*[:=]\s*\d+/, 'the module must not carry its own question count');
  assert.doesNotMatch(block, /marks\s*[:=]\s*\{[^}]*\d/, 'nor its own marks distribution');
});

test('the generator follows the blueprint when one exists', () => {
  assert.match(worker, /const blueprintBlock=examBlueprintPrompt\(blueprint\);/);
  assert.match(worker, /\(blueprintBlock\?`\\n\$\{blueprintBlock\}`:''\)/);
  assert.match(worker, /async function generateExamQuestions\(env, subjectName, grade, topic, count, parts, blueprint\)/);
  assert.match(worker, /await examBlueprintFor\(env, subject\.name, subject\.grade\)/);
});

test('a draft without a blueprint is labelled, and still generates', () => {
  assert.match(worker, /function blueprintNote\(subjectName, grade, blueprint\)/);
  assert.match(worker, /المسودة مش مبنية على نظام الوزارة لسه/);
  assert.match(worker, /المسودة متبنية على نظام ورقة الوزارة/);
  // The label is added to the note that already goes out with the draft, not as a refusal.
  assert.match(worker, /const note = \[blueprintNote\(subject\.name,subject\.grade,blueprint\), capMessage/);
  assert.doesNotMatch(worker.slice(worker.indexOf("if (path==='/api/admin/platform/exams/ai-draft'"), worker.indexOf("if (path==='/api/admin/platform/exams/ai-draft'") + 2200), /return reply\(request,env,\{success:false,error:'مفيش نظام/, 'generation is not blocked');
});

test('the panel can list the pairs that still have no blueprint', () => {
  assert.match(worker, /path==='\/api\/admin\/platform\/exam-blueprints' && method==='GET'/);
  assert.match(worker, /const missing=pairs\.filter\(p=>!p\.has_blueprint\);/);
  assert.match(admin, /async function loadExamBlueprintCoverage\(\)\{/);
  assert.match(admin, /المواد اللي لسه من غير نظام امتحان وزارة/);
  assert.match(admin, /id="examBlueprintReload"/);
});
