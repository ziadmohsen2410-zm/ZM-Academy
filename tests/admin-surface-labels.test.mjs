// The admin screens he opens must speak Arabic: no raw status code, no English token, and an empty
// state for each list instead of a blank table.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const admin = fs.readFileSync(new URL('../admin.html', import.meta.url), 'utf8');

test('an exam status never falls back to the raw code', () => {
  assert.doesNotMatch(admin, /\[e\.status\]\|\|e\.status/, 'the exam table maps the status');
  assert.match(admin, /\[e\.status\]\|\|'حالة غير معروفة'/);
});

test('an exam attempt status reads in Arabic, not as submitted or graded', () => {
  assert.match(admin, /attemptLabels=\{submitted:'بانتظار تصحيح المقالي',graded:'مصحح'/);
  assert.doesNotMatch(admin, /المحاولة #\$\{a\.id\} · \$\{esc\(a\.status\)\}/);
});

test('each admin list he opens has an Arabic empty state', () => {
  assert.match(admin, /لا توجد اختبارات/, 'the exams table');
  assert.match(admin, /مفيش طلبات معلقة/, 'retake requests');
  assert.match(admin, /لا توجد طلبات في هذا التصنيف/, 'join requests');
  assert.match(admin, /مفيش طلبات هنا/, 'grade transfer requests');
});
