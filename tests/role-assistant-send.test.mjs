import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import jsdomPackage from 'jsdom';
const { JSDOM } = jsdomPackage;
// Clicking send on the teacher and parent assistants must reach the real route and show the reply.
for (const [file, send, prompt, thread, route] of [
  ['teacher.html', 'tAiSend', 'tAiPrompt', 'tAiThread', '/api/admin/platform/teacher-ai'],
  ['parent.html', 'pAiSend', 'pAiPrompt', 'pAiThread', '/api/parent/ai'],
]) {
  test(file + ' assistant send reaches ' + route, async () => {
    const calls = [];
    const dom = new JSDOM(fs.readFileSync(file, 'utf8'), { runScripts: 'dangerously', url: 'http://localhost/' + file, pretendToBeVisual: true,
      beforeParse(w) { w.fetch = async (u, o) => { calls.push({ u: String(u), auth: o?.headers?.Authorization }); return { ok: true, status: 200, json: async () => ({ success: true, text: 'رد تجريبي' }) }; };
        w.localStorage.setItem('zm_teacher_token', 'tok'); w.localStorage.setItem('zm_parent_token', 'tok'); } });
    await new Promise(r => setTimeout(r, 600));
    const d = dom.window.document;
    d.getElementById(prompt).value = 'سؤال'; d.getElementById(send).click();
    await new Promise(r => setTimeout(r, 400));
    assert.ok(calls.some(c => c.u.endsWith(route) && c.auth === 'Bearer tok'), 'route not called with token');
    assert.match(d.getElementById(thread).textContent, /رد تجريبي/);
    dom.window.close();
  });
}
