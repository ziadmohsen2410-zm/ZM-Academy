import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import jsdomPackage from 'jsdom';
const { JSDOM } = jsdomPackage;

test('teacher page lists own lessons, sections and unlock requests, and uploads in parts', async () => {
  const calls = [];
  const dom = new JSDOM(fs.readFileSync('teacher.html', 'utf8'), { runScripts: 'dangerously', url: 'http://localhost/teacher.html', pretendToBeVisual: true,
    beforeParse(w) {
      w.URL.createObjectURL = () => 'blob:x'; w.URL.revokeObjectURL = () => {};
      w.HTMLMediaElement.prototype.load = function () { setTimeout(() => { Object.defineProperty(this, 'duration', { value: 300 }); this.onloadedmetadata && this.onloadedmetadata(); }, 0); };
      Object.defineProperty(w.HTMLMediaElement.prototype, 'src', { set() { this.load(); }, get() { return ''; } });
      w.localStorage.setItem('zm_teacher_token', 'tok');
      w.fetch = async (u, o = {}) => {
        const url = String(u).replace(/^https:\/\/[^/]+/, ''); calls.push((o.method || 'GET') + ' ' + url);
        let body = { success: true };
        if (url === '/api/admin/platform/video/my-materials') body = { success: true, materials: [{ id: 7, title: 'درس 1' }] };
        else if (/\/materials\/7\/sections$/.test(url) && !o.method) body = { success: true, sections: [{ id: 1, position: 1, title: 'جزء', duration_seconds: 60 }] };
        else if (/\/materials\/7\/sections$/.test(url)) body = { success: true, id: 11, part_bytes: 20971520 };
        else if (/\/part\?index=1$/.test(url)) body = { success: true, partNumber: 1, etag: 'e' };
        else if (url.endsWith('unlock-requests')) body = { success: true, requests: [{ id: 3, student_name: 'طالب', material_title: 'درس 1', section_title: 'جزء', reason: 'سبب' }] };
        return { ok: true, status: 200, json: async () => body };
      };
    } });
  await new Promise(r => setTimeout(r, 500));
  const d = dom.window.document;
  dom.window.tvInit(); await new Promise(r => setTimeout(r, 300));
  assert.equal(d.getElementById('tvMaterial').options.length, 1);
  assert.match(d.getElementById('tvList').textContent, /جزء/);
  assert.match(d.getElementById('tvReqList').textContent, /طالب/);
  const input = d.getElementById('tvFile');
  Object.defineProperty(input, 'files', { value: [new dom.window.File([new Uint8Array(1000)], 'a.mp4', { type: 'video/mp4' })] });
  input.dispatchEvent(new dom.window.Event('change')); await new Promise(r => setTimeout(r, 600));
  assert.match(d.getElementById('tvMsg').textContent, /تم رفع الجزء بنجاح/);
  assert.ok(calls.some(c => /POST .*\/materials\/section\/11\/complete$/.test(c)));
  dom.window.close();
});

test('unlock requests are scoped to a teacher\'s own sections on the server', () => {
  const s = fs.readFileSync('worker.js', 'utf8');
  assert.ok(s.includes("(?=0 OR m.teacher_admin_id=?)"));
  assert.ok(s.includes("الطلب ده مش على محتوى بتاعك"));
  assert.ok(s.includes("path==='/api/admin/platform/video/my-materials'"));
});
