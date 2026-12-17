// The admin drafts an exam with the same assistant the teacher uses. The route must not fork the
// prompt, and it must not create an exam that belongs to nobody: no owner, no draft.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const worker = fs.readFileSync(new URL('../worker.js', import.meta.url), 'utf8');
const adminHtml = fs.readFileSync(new URL('../admin.html', import.meta.url), 'utf8');

const route = (() => {
  const start = worker.indexOf("path==='/api/admin/platform/exams/ai-draft'");
  assert.ok(start > 0, 'the admin ai-draft route exists');
  // Slice to the next route rather than a fixed length: the route grows as it learns to say more,
  // and a fixed window silently stops reading the lines at its end.
  const next = worker.indexOf("/^\\/api\\/admin\\/platform\\/exams", start);
  return worker.slice(start, next > start ? next : start + 9000);
})();

test('the admin draft reuses the one assistant, not a second prompt', () => {
  assert.match(route, /generateExamQuestions\(env, subject\.name, subject\.grade, topic, count, curriculumUnits, blueprint, examTypePlanFromText\(topic\)\)/);
  assert.doesNotMatch(route, /systemPrompt|messages:\s*\[/, 'no prompt is written inline in the route');
});

test('an admin draft without a teacher is refused, and the exam carries the owner', () => {
  assert.match(route, /if \(!ownerProfile\) return reply\(request,env,\{success:false/);
  assert.match(route, /teacherProfileExists\(env,ownerProfile\)/);
  assert.match(route, /INSERT INTO exams\([\s\S]*owner_teacher_profile_id\) VALUES/);
  assert.match(route, /admin\.username,ownerProfile\)\.run\(\)/, 'the draft is created already owned');
});

test('the draft states its limits and its edition instead of staying quiet', () => {
  assert.match(route, /countCapped/);
  assert.match(route, /edition_warning:editionWarning\|\|null/);
  assert.match(route, /coverage_warning:curriculumWarning\|\|null/);
  assert.match(route, /stage:gen\.stage\|\|null/);
});

test('the admin panel offers the draft with subject, teacher, topic and count', () => {
  for (const id of ['examAiSubject', 'examAiOwner', 'examAiTopic', 'examAiCount', 'examAiBtn']) {
    assert.ok(adminHtml.includes('id="' + id + '"'), id + ' is on the admin page');
  }
  assert.match(adminHtml, /\/api\/admin\/platform\/exams\/ai-draft/);
  assert.match(adminHtml, /owner_teacher_profile_id:ownerProfile/);
});
