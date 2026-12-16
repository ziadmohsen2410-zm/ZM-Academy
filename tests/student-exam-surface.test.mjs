// What a student reads about an exam: no internal draft note, the teacher's name, and the marks
// already earned while the essays are still being marked.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const worker = fs.readFileSync(new URL('../worker.js', import.meta.url), 'utf8');
const student = fs.readFileSync(new URL('../student.html', import.meta.url), 'utf8');

test('the student exam list drops the assistant draft note and names the teacher', () => {
  const start = worker.indexOf("path==='/api/student/platform/exams'");
  assert.ok(start > 0);
  const block = worker.slice(start, start + 6000);
  assert.match(block, /INTERNAL_DRAFT_NOTE='مسودة أنشأها مساعد'/, 'the internal note is named once');
  assert.match(block, /description\.startsWith\(INTERNAL_DRAFT_NOTE\)\?null/, 'and stripped from what the student reads');
  assert.match(block, /tp\.display_name AS teacher_name/, 'the teacher is joined in');
  assert.match(block, /teacher_name: exam\.teacher_name\|\|''/, 'and returned with the exam');
});

test('the student exam card shows the teacher and no draft line', () => {
  assert.match(student, /المدرس: \$\{esc\(e\.teacher_name\)\}/, 'the card names the teacher');
  assert.match(student, /\$\{e\.description\?/, 'the description is optional, not a draft note');
});

test('a submitted attempt shows the objective marks it already earned', () => {
  assert.match(worker, /const partial=attempt\.status==='submitted';/);
  assert.match(worker, /score:showResults\?attempt\.score:null/, 'the earned score is returned');
  assert.match(worker, /partial:showResults&&partial/);
  assert.match(student, /درجة الأسئلة الموضوعية اللي اتصححت/, 'and the screen says what the number is');
  assert.match(student, /الأسئلة المقالية لسه بتتصحح/, 'with the essays still pending');
});
