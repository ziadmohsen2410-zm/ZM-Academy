// After a student submits, the exam card above the answer box must show the new state instead of
// staying at «المحاولات: 0/1» with «بدء الاختبار». This drives the real page in a DOM.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';

const html = fs.readFileSync(new URL('../student.html', import.meta.url), 'utf8');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function respond(body) {
  return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
}

test('the exam card re-renders from the submit response', async () => {
  let submitted = false;
  const exam = () => ({
    id: 18, title: 'الفلسفة والمنطق', teacher_name: 'مدرس', duration_minutes: 90, attempts_allowed: 1,
    my_attempts: submitted ? 1 : 0, active_attempt_id: null, locked: submitted,
    last_attempt_id: submitted ? 2 : null, last_attempt_status: submitted ? 'submitted' : null,
    retake_request: null,
  });
  const dom = new JSDOM(html, {
    runScripts: 'dangerously', url: 'https://academy.example/student.html', pretendToBeVisual: true,
    beforeParse(window) {
      window.localStorage.setItem('zm_student_token', 'T');
      window.matchMedia = window.matchMedia || (() => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
      window.fetch = async (url, init = {}) => {
        const path = String(url).replace(/^https?:\/\/[^/]+/, '');
        const method = String(init.method || 'GET').toUpperCase();
        if (path.startsWith('/api/student/platform/exams/18/start')) return respond({ success: true, attempt_id: 2, exam: { duration_minutes: 90 }, questions: [{ id: 1, type: 'mcq', question_text: 'سؤال', options: ['أ', 'ب'] }] });
        if (path.startsWith('/api/student/platform/exam-attempts/2/submit')) { submitted = true; return respond({ success: true, status: 'submitted', results_pending_manual: true }); }
        if (path.startsWith('/api/student/platform/exam-attempts/2/result')) return respond({ success: true, status: 'submitted', score: 5, max_score: 30, partial: true, results_pending_manual: true });
        if (path.startsWith('/api/student/platform/exams') && method === 'GET') return respond({ success: true, exams: [exam()] });
        if (path.startsWith('/api/student/platform/exam-attempts/2/answers')) return respond({ success: true });
        return respond({ success: true });
      };
    },
  });
  const { window } = dom;
  await wait(1200);
  const doc = window.document;
  const examsTab = [...doc.querySelectorAll('a,button')].find((el) => el.textContent.trim() === 'الاختبارات');
  assert.ok(examsTab, 'the exams tab exists');
  examsTab.click();
  await wait(600);
  const startBtn = doc.querySelector('[data-start="18"]');
  assert.ok(startBtn, 'the start button renders: ' + doc.body.innerHTML.slice(0, 200));
  assert.match(doc.body.textContent, /المحاولات: 0\/1/);
  startBtn.click();
  await wait(600);
  const form = doc.querySelector('form[id^="examForm-"]');
  assert.ok(form, 'the exam form opens');
  form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  await wait(900);
  const text = doc.body.textContent;
  assert.match(text, /المحاولات: 1\/1/, 'the card shows the used attempt: ' + text.slice(0, 300));
  assert.match(text, /تم التسليم/, 'and the submitted state');
  assert.match(text, /عرض النتيجة/, 'with the result button');
  assert.match(text, /5 من 30/, 'and the partial objective score');
  assert.doesNotMatch(text, /\(submitted\)/, 'no raw status token reaches the student');
  dom.window.close();
});
