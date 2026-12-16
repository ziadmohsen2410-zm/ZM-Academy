// The draft failed with «الخادم مش متاح دلوقتي» although the provider key was fine. Cause: each
// call asked for up to twelve questions with a very large output budget, which the provider
// answered slowly enough to hit the per-call abort, and the client replaced the server's Arabic
// reason with a generic line. Small batches, a short budget and the server's own words fix it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const worker = fs.readFileSync(new URL('../worker.js', import.meta.url), 'utf8');
const admin = fs.readFileSync(new URL('../admin.html', import.meta.url), 'utf8');

test('a draft asks the model in small batches, two at a time', () => {
  const loop = worker.slice(worker.indexOf('async function generateExamQuestions'), worker.indexOf('async function generateExamJson'));
  assert.match(loop, /asks\.push\(Math\.min\(6,/, 'six questions per call');
  assert.doesNotMatch(loop, /Math\.min\(12,/);
  assert.match(loop, /const CONCURRENT_BATCHES=2;/, 'a full paper needs more than one batch, so two run together');
  assert.match(loop, /const budgetMs=90000;/, 'a wall-clock budget keeps a long draft from being cut off');
  assert.match(loop, /while\(!usePlan && collected\.length<wanted && Date\.now\(\)-startedAt<budgetMs\)/);
  assert.match(loop, /if\(got\.length===before\)\{ stalls\+=1; if\(stalls>=2\) break; \} else stalls=0;/, 'a model that keeps returning the other type stops the section instead of burning calls');
  assert.match(loop, /if\(!collected\.length && firstFailure\) return firstFailure;/, 'a draft with nothing collected reports the provider failure');
});

test('the provider call keeps its output budget small and fails fast', () => {
  const gen = worker.slice(worker.indexOf('async function generateExamJson'), worker.indexOf('function examAiFailureMessage'));
  assert.match(gen, /max_tokens:Math\.min\(2200,500\+Number\(count\|\|5\)\*220\)/);
  assert.match(gen, /ctl\.abort\(\); \}catch\(e\)\{\} \},22000\)/, 'a slow call is abandoned at 22s');
  assert.match(gen, /\[429,500,502,503,504\]\.includes/, 'a busy provider gets a pause, not a hammering');
});

test('a busy provider is named in Arabic, with its code', () => {
  assert.match(worker, /خدمة المساعد مشغولة دلوقتي \(خطأ '\+code\+'\)/);
});

test('the panel keeps the server reason instead of a generic line', () => {
  const mapper = admin.slice(admin.indexOf('function arabicApiError('), admin.indexOf('// The page paints before'));
  const fn = new Function(`${mapper}; return arabicApiError;`)();
  assert.equal(fn({ status: 502, message: 'المساعد ما ردّش في الوقت المسموح بعد محاولتين.' }), 'المساعد ما ردّش في الوقت المسموح بعد محاولتين.');
  assert.equal(fn({ status: 503, message: 'المساعد غير متاح حاليًا. جرّب بعد قليل.' }), 'المساعد غير متاح حاليًا. جرّب بعد قليل.');
  assert.equal(fn({ status: 401, message: 'انتهت الجلسة' }), 'انتهت جلسة الدخول. حدّث الصفحة أو سجّل الدخول من جديد.');
  assert.equal(fn({ status: 502, message: 'Bad Gateway' }), 'الخادم مش متاح دلوقتي. جرّب تاني بعد لحظات.');
});

test('the draft limit says how long is left, and the screen shows the count', () => {
  const teacher = fs.readFileSync(new URL('../teacher.html', import.meta.url), 'utf8');
  assert.match(worker, /function arabicMinutesPhrase/, 'Arabic minutes wording exists');
  assert.match(worker, /وصلت لحد ٥ مسودات في الساعة، جرّب تاني بعد '\+arabicMinutesPhrase\(minutesLeft\)/, 'the refusal names the wait');
  assert.match(worker, /exams\/ai-draft\/limit/, 'the screen can read the remaining count');
  assert.match(worker, /remaining:windowState\.remaining/, 'the count is reported');
  assert.match(teacher, /id="examAiQuota"/, 'the count has a place on the screen');
  assert.match(teacher, /function loadAiQuota\(\)/, 'the screen loads it');
  assert.match(teacher, /btn\.disabled=left<=0/, 'the button stops when the hour is spent');
});
