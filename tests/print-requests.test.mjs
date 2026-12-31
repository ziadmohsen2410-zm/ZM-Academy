// Print requests end to end: the student files a request (no download, no
// sending), the admin is notified, lists it, and completing it updates the
// status and tells the student.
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

const db = new DatabaseSync(':memory:');
db.exec(fs.readFileSync(new URL('../migrations/003_preview_legacy_core.sql', import.meta.url), 'utf8'));
const env = { DB: d1(db), ALLOWED_ORIGINS: 'https://academy.example' };
const ctx = { waitUntil() {} };
const call = (token, method, path, body) => worker.fetch(new Request('https://academy.example' + path, {
  method,
  headers: { Authorization: 'Bearer ' + token, Origin: 'https://academy.example', 'Content-Type': 'application/json' },
  body: body ? JSON.stringify(body) : undefined,
}), env, ctx);

await call('bogus', 'GET', '/api/student/platform/me');

db.exec(`INSERT INTO students(id,name,phone,grade) VALUES (1,'طالب تجريبي','01000000001','الصف الأول الثانوي')`);
db.exec(`CREATE TABLE IF NOT EXISTS account_devices (
  id INTEGER PRIMARY KEY AUTOINCREMENT, account_type TEXT NOT NULL, account_id INTEGER NOT NULL,
  device_token_hash TEXT NOT NULL, device_name TEXT NOT NULL DEFAULT 'جهاز', status TEXT NOT NULL DEFAULT 'pending',
  previous_device_id INTEGER, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, reviewed_at TEXT, reviewed_by INTEGER,
  UNIQUE(account_type, account_id, device_token_hash))`);
db.prepare(`INSERT INTO account_devices(account_type,account_id,device_token_hash,status) VALUES ('student',1,'dev1','approved')`).run();
db.prepare(`INSERT INTO student_sessions(student_id,token_hash,device_token_hash,expires_at) VALUES (1,?,'dev1',datetime('now','+1 day'))`).run(await hash('S1'));
db.prepare(`INSERT INTO admin_users(id,username,password_hash,role,display_name) VALUES (1,'root','x','super_admin','root')`).run();
db.prepare(`INSERT INTO admin_sessions(admin_id,token_hash,expires_at,device_token_hash) VALUES (1,?,datetime('now','+1 day'),'devA')`).run(await hash('A1'));
db.exec(`INSERT INTO subjects(id,name,grade) VALUES (11,'الفلسفة والمنطق','الصف الأول الثانوي')`);
db.exec(`INSERT INTO student_subjects(student_id,subject_id) VALUES (1,11)`);
db.exec(`ALTER TABLE materials ADD COLUMN teacher_admin_id INTEGER`);
db.exec(`INSERT INTO materials(id,subject_id,title,type,price,is_free,file_key) VALUES (21,11,'مذكرة الفلسفة','pdf',0,1,'materials/21.pdf')`);

test('printing off in admin refuses the request', async () => {
  const res = await call('S1', 'POST', '/api/student/print-requests', { material_id: 21 });
  assert.equal(res.status, 403);
});

test('student request is stored, admin notified, duplicate reuses the pending request', async () => {
  await call('A1', 'PUT', '/api/admin/platform/settings', { general: { printEnabled: true, printWhatsapp: '01000000002', printLibraryName: 'مكتبة الأكاديمية', printMessage: '' } });
  const res = await call('S1', 'POST', '/api/student/print-requests', { material_id: 21, library_name: 'مكتبة الطالب', library_whatsapp: '01000000003' });
  assert.equal(res.status, 201, JSON.stringify(await res.clone().json()));
  const body = await res.json();
  assert.ok(body.request_id > 0);
  const row = db.prepare(`SELECT * FROM print_requests WHERE id=?`).get(body.request_id);
  assert.equal(row.student_name, 'طالب تجريبي');
  assert.equal(row.student_phone, '01000000001');
  assert.equal(row.material_title, 'مذكرة الفلسفة');
  assert.equal(row.subject_name, 'الفلسفة والمنطق');
  assert.equal(row.grade, 'الصف الأول الثانوي');
  assert.equal(row.library_whatsapp, '201000000003');
  assert.equal(row.status, 'pending');
  const note = db.prepare(`SELECT * FROM user_notifications WHERE user_type='admin' AND title='طلب طباعة جديد'`).get();
  assert.ok(note, 'admin bell carries the print request');
  const again = await call('S1', 'POST', '/api/student/print-requests', { material_id: 21 });
  const againBody = await again.json();
  assert.equal(againBody.duplicate, true);
  assert.equal(againBody.request_id, body.request_id);
});

test('admin lists the request and completing it updates status and notifies the student', async () => {
  const list = await (await call('A1', 'GET', '/api/admin/platform/print-requests')).json();
  assert.equal(list.requests.length, 1);
  assert.equal(list.settings.printLibraryName, 'مكتبة الأكاديمية');
  const id = list.requests[0].id;
  const done = await call('A1', 'POST', `/api/admin/platform/print-requests/${id}/complete`,
    { sent_to_name: 'مكتبة الطالب', sent_to_whatsapp: '201000000003' });
  assert.equal(done.status, 200, JSON.stringify(await done.clone().json()));
  const row = db.prepare(`SELECT * FROM print_requests WHERE id=?`).get(id);
  assert.equal(row.status, 'completed');
  assert.equal(row.sent_to_name, 'مكتبة الطالب');
  assert.ok(row.completed_at);
  const note = db.prepare(`SELECT * FROM user_notifications WHERE user_type='student' AND title='طلب الطباعة اتبعت للمكتبة'`).get();
  assert.ok(note, 'student bell carries the completion');
});

test('saving general settings never wipes the print library setup', async () => {
  await call('A1', 'PUT', '/api/admin/platform/settings', { general: { academyName: 'ZM Academy' } });
  const list = await (await call('A1', 'GET', '/api/admin/platform/print-requests')).json();
  assert.equal(list.settings.printEnabled, true);
  assert.equal(list.settings.printWhatsapp, '01000000002');
  assert.equal(list.settings.printLibraryName, 'مكتبة الأكاديمية');
});

test('priced printing: student pays first, admin approves payment before completing', async () => {
  await call('A1', 'PUT', '/api/admin/platform/settings', { general: { printPrice: 25, extraViewsPrice: 40, extraViewsCount: 5 } });
  // No payment method chosen yet: refused, like buying a note.
  const refused = await call('S1', 'POST', '/api/student/print-requests', { material_id: 21 });
  assert.equal(refused.status, 400);
  const res = await call('S1', 'POST', '/api/student/print-requests',
    { material_id: 21, payment_method: 'wallet', payment_reference: 'TXN-1' });
  assert.equal(res.status, 201, JSON.stringify(await res.clone().json()));
  const list = await (await call('A1', 'GET', '/api/admin/platform/print-requests')).json();
  assert.equal(list.settings.printPrice, 25);
  assert.equal(list.settings.extraViewsPrice, 40);
  assert.equal(list.settings.extraViewsCount, 5);
  const req = list.requests.find((r) => r.status === 'pending');
  assert.equal(Number(req.price), 25);
  assert.equal(req.payment_method, 'wallet');
  assert.equal(req.payment_status, 'pending');
  // Cannot complete (send the file) before the payment is approved.
  const early = await call('A1', 'POST', `/api/admin/platform/print-requests/${req.id}/complete`,
    { sent_to_name: 'مكتبة الأكاديمية', sent_to_whatsapp: '201000000002' });
  assert.equal(early.status, 409);
  const approved = await call('A1', 'POST', `/api/admin/platform/print-requests/${req.id}/payment`, { decision: 'approve' });
  assert.equal(approved.status, 200);
  const done = await call('A1', 'POST', `/api/admin/platform/print-requests/${req.id}/complete`,
    { sent_to_name: 'مكتبة الأكاديمية', sent_to_whatsapp: '201000000002' });
  assert.equal(done.status, 200, JSON.stringify(await done.clone().json()));
});

test('priced extra views: student pays first, admin approval opens the views', async () => {
  db.exec(`INSERT INTO materials(id,subject_id,title,type,price,is_free,file_key) VALUES (31,11,'درس فيديو','video',0,1,NULL)`);
  const denied = await call('S1', 'POST', '/api/student/platform/video/sections/41/unlock-request', {});
  assert.equal(denied.status, 404, 'section must exist first');
  await call('S1', 'GET', '/api/student/platform/video/materials/31');
  db.exec(`INSERT INTO video_sections(id,material_id,position,title,file_key) VALUES (41,31,1,'جزء أول','v/41.mp4')`);
  const refused = await call('S1', 'POST', '/api/student/platform/video/sections/41/unlock-request', {});
  assert.equal(refused.status, 400, 'priced extra views need a payment method');
  const res = await call('S1', 'POST', '/api/student/platform/video/sections/41/unlock-request',
    { payment_method: 'cash' });
  assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
  const body = await res.json();
  assert.equal(body.price, 40);
  assert.equal(body.requested_views, 5);
  assert.equal(body.payment_status, 'pending');
  const list = await (await call('A1', 'GET', '/api/admin/platform/video/materials/unlock-requests')).json();
  const req = list.requests.find((r) => Number(r.section_id) === 41);
  assert.equal(Number(req.price), 40);
  assert.equal(req.payment_method, 'cash');
  const review = await call('A1', 'POST', `/api/admin/platform/video/materials/unlock-requests/${req.id}/review`,
    { decision: 'approve' });
  assert.equal(review.status, 200, JSON.stringify(await review.clone().json()));
  const row = db.prepare(`SELECT status,payment_status,granted_views FROM video_unlock_requests WHERE id=?`).get(req.id);
  assert.equal(row.status, 'approved');
  assert.equal(row.payment_status, 'approved');
  assert.equal(row.granted_views, 5);
  const ent = db.prepare(`SELECT views_allowed FROM video_entitlements WHERE student_id=1 AND section_id=41`).get();
  assert.equal(ent.views_allowed, 8, 'default 3 + 5 paid extra views');
});

test('pending summary counts every request type for the external menu counters', async () => {
  db.exec(`INSERT INTO print_requests(student_id,material_id,material_title,status) VALUES (1,21,'مذكرة عدّاد','pending')`);
  const summary = await (await call('A1', 'GET', '/api/admin/platform/pending-summary')).json();
  const byKey = Object.fromEntries((summary.items || []).map((i) => [i.key, i]));
  for (const key of ['print-requests', 'extra-views', 'grade-requests', 'password-resets', 'retakes', 'notif-deletes']) {
    assert.ok(byKey[key], `missing counter ${key}`);
    assert.equal(typeof byKey[key].count, 'number');
    assert.ok(byKey[key].section, `counter ${key} needs a section`);
  }
  assert.ok(byKey['print-requests'].count >= 1);
  assert.equal(byKey['print-requests'].section, 'printing');
});

test('admin can delete an old print request', async () => {
  const row = db.prepare(`INSERT INTO print_requests(student_id,material_id,material_title,status) VALUES (1,21,'طلب قديم','completed')`).run();
  const id = Number(row.lastInsertRowid);
  const res = await call('A1', 'DELETE', `/api/admin/platform/print-requests/${id}`);
  assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
  assert.equal(db.prepare(`SELECT id FROM print_requests WHERE id=?`).get(id), undefined);
  const again = await call('A1', 'DELETE', `/api/admin/platform/print-requests/${id}`);
  assert.equal(again.status, 404);
});

test('server print link: teacher-uploaded file, landing does not burn it, one successful open then used', async () => {
  db.prepare(`INSERT INTO admin_users(id,username,password_hash,role,display_name) VALUES (2,'teacher1','x','teacher','مدرس')`).run();
  db.exec(`INSERT INTO materials(id,subject_id,title,type,price,is_free,file_key,teacher_admin_id) VALUES (22,11,'مذكرة مدرس','pdf',0,1,'materials/teacher-note.pdf',2)`);
  const ins = db.prepare(`INSERT INTO print_requests(student_id,material_id,student_name,student_phone,material_title,subject_name,grade,status) VALUES (1,22,'طالب تجريبي','01000000001','مذكرة مدرس','الفلسفة والمنطق','الصف الأول الثانوي','pending')`).run();
  const reqId = Number(ins.lastInsertRowid);
  const sent = await call('A1', 'POST', `/api/admin/platform/print-requests/${reqId}/send-link`,
    { sent_to_name: 'مكتبة الأكاديمية', sent_to_whatsapp: '201000000002' });
  assert.equal(sent.status, 200, JSON.stringify(await sent.clone().json()));
  const { url, expires_in_seconds } = await sent.json();
  assert.match(url, /^https:\/\/academy\.example\/api\/print-file\/[A-Za-z0-9_-]{32,}$/);
  assert.equal(expires_in_seconds, 7200);
  const token = url.split('/').pop();
  const linkRow = db.prepare(`SELECT * FROM print_file_links WHERE print_request_id=?`).get(reqId);
  assert.ok(linkRow);
  assert.notEqual(linkRow.token_hash, token, 'only the token hash is stored');
  assert.equal(linkRow.used_at, null);
  const open = (method, ua) => worker.fetch(new Request(url, { method, headers: { 'user-agent': ua, 'CF-Connecting-IP': '203.0.113.9' } }), env, ctx);
  const landing = await open('GET', 'LibraryBrowser/1.0');
  assert.equal(landing.status, 200);
  assert.match(await landing.text(), /افتح صفحة الطباعة فقط/);
  assert.equal(db.prepare(`SELECT used_at FROM print_file_links WHERE id=?`).get(linkRow.id).used_at, null, 'landing/preview must not burn the link');
  const realFetch = globalThis.fetch;
  env.GITHUB_STORAGE_TOKEN = 'test-only';
  globalThis.fetch = async (input, init) => {
    const target = String(input && input.url ? input.url : input);
    if (target.includes('api.github.com')) {
      const body = '%PDF-teacher-note';
      const range = init?.headers?.Range;
      const m = range && /^bytes=(\d+)-(\d*)$/.exec(range);
      if (m) {
        const start = Number(m[1]);
        const end = m[2] === '' ? body.length - 1 : Math.min(Number(m[2]), body.length - 1);
        return new Response(body.slice(start, end + 1), { status: 206, headers: {
          'Content-Type': 'application/pdf', 'Content-Range': `bytes ${start}-${end}/${body.length}`,
          'Content-Length': String(end - start + 1) } });
      }
      return new Response(body, { status: 200, headers: { 'Content-Type': 'application/pdf', 'Content-Length': String(body.length) } });
    }
    return realFetch(input, init);
  };
  try {
    // Button press opens the print-only page: print button, no download.
    const page = await open('POST', 'LibraryBrowser/1.0');
    assert.equal(page.status, 200);
    const pageHtml = await page.text();
    assert.match(pageHtml, /طباعة فقط/);
    assert.match(pageHtml, /id="printBtn"/);
    assert.match(pageHtml, /afterprint/);
    assert.ok(!pageHtml.includes('download'), 'print-only page carries no download');
    assert.match(pageHtml, /PDFDataRangeTransport/, 'file arrives in chunks, first page first');
    assert.match(pageHtml, /rangeChunkSize:CHUNK/);
    assert.match(pageHtml, /الصفحة الأولى ظهرت/, 'first page shows while the rest prepares');
    assert.match(pageHtml, /rel="preload" as="script"/, 'pdf library preloaded');
    assert.equal(db.prepare(`SELECT used_at FROM print_file_links WHERE id=?`).get(linkRow.id).used_at, null, 'page shell alone does not claim yet');
    // The page's own byte fetch is the one and only entry.
    const bytes = () => worker.fetch(new Request(url, { method: 'POST', headers: { 'user-agent': 'LibraryBrowser/1.0', 'CF-Connecting-IP': '203.0.113.9', 'X-ZM-Print-Bytes': '1' } }), env, ctx);
    const file = await bytes();
    assert.equal(file.status, 200);
    assert.match(file.headers.get('content-type') || '', /application\/octet-stream/);
    assert.equal(file.headers.get('content-disposition'), 'inline', 'no filename to save');
    assert.equal(await file.text(), '%PDF-teacher-note');
    assert.ok(db.prepare(`SELECT used_at FROM print_file_links WHERE id=?`).get(linkRow.id).used_at);
    // Dead forever after that one entry: same browser, another person, landing.
    assert.equal((await bytes()).status, 410, 'second entry never loads again');
    const other = await open('POST', 'SomeoneElse/2.0');
    assert.equal(other.status, 410, 'forwarded link does not open for anyone else');
    const landingAfter = await open('GET', 'SomeoneElse/2.0');
    assert.equal(landingAfter.status, 410);
    const landingSame = await open('GET', 'LibraryBrowser/1.0');
    assert.equal(landingSame.status, 410, 'even the first opener cannot re-enter');
    // Internal range chunks of that same entry, same device only.
    const chunk = (ua, ip) => worker.fetch(new Request(url, { method: 'POST', headers: {
      'user-agent': ua, 'CF-Connecting-IP': ip, 'X-ZM-Print-Bytes': '1', Range: 'bytes=0-3' } }), env, ctx);
    const part = await chunk('LibraryBrowser/1.0', '203.0.113.9');
    assert.equal(part.status, 206);
    assert.equal(part.headers.get('content-range'), 'bytes 0-3/17');
    assert.equal(await part.text(), '%PDF');
    assert.equal((await chunk('SomeoneElse/2.0', '203.0.113.9')).status, 410, 'forwarded link gets no chunks');
    assert.equal((await chunk('LibraryBrowser/1.0', '198.51.100.7')).status, 410, 'another network gets no chunks');
  } finally {
    globalThis.fetch = realFetch;
    delete env.GITHUB_STORAGE_TOKEN;
  }
  // An expired unused link is dead too.
  const sent2 = await call('A1', 'POST', `/api/admin/platform/print-requests/${reqId}/send-link`,
    { sent_to_name: 'مكتبة الأكاديمية', sent_to_whatsapp: '201000000002' });
  const { url: url2 } = await sent2.json();
  db.prepare(`UPDATE print_file_links SET expires_at=? WHERE print_request_id=? AND used_at IS NULL`).run(Math.floor(Date.now()/1000)-1, reqId);
  const expired = await worker.fetch(new Request(url2, { headers: { 'user-agent': 'LibraryBrowser/1.0' } }), env, ctx);
  assert.equal(expired.status, 410);
});

test('admin print UI: server one-time link is primary, download is backup only, no prefetch onto admin phone', () => {
  const admin = fs.readFileSync(new URL('../admin.html', import.meta.url), 'utf8');
  assert.ok(admin.includes('حذف الطلب'));
  assert.ok(admin.includes('__deletePrintRequest'));
  assert.ok(admin.includes('/send-link'));
  assert.ok(admin.includes('رابط الطباعة جاهز من السيرفر'));
  assert.ok(admin.includes('افتح محادثة المكتبة بالرسالة والرابط'));
  assert.ok(admin.includes('رابط صفحة الطباعة فقط (مرة واحدة'));
  assert.ok(admin.includes('نزّل الملف عندي (احتياطي)'));
  assert.ok(!admin.includes('prefetchPrintFiles'));
  assert.ok(admin.indexOf('افتح محادثة المكتبة بالرسالة والرابط') < admin.indexOf('نزّل الملف عندي (احتياطي)'));
});

test('every writing field lifts above the phone keyboard in all portals', () => {
  const js = fs.readFileSync(new URL('../assets/zm-design-2026.js', import.meta.url), 'utf8');
  const css = fs.readFileSync(new URL('../assets/zm-design-2026.css', import.meta.url), 'utf8');
  assert.ok(js.includes('--zm-vv-h'), 'visual viewport height published for the keyboard');
  assert.ok(js.includes('visualViewport'));
  assert.ok(js.includes('focusin'));
  assert.ok(css.includes('scroll-margin-bottom:calc(var(--zm-kb-h) + 46vh)'));
  assert.ok(css.includes('--zm-kb-h'));
  for (const page of ['admin.html', 'student.html', 'teacher.html', 'parent.html', 'assistant.html']) {
    const html = fs.readFileSync(new URL('../' + page, import.meta.url), 'utf8');
    assert.ok(html.includes('zm-design-2026.js?v=20261231i') && html.includes('interactive-widget=resizes-content'), page + ' loads the keyboard layer');
  }
});

test('auto-compressed print copy: registered once, link serves the small copy not the original', async () => {
  const ins = db.prepare(`INSERT INTO print_requests(student_id,material_id,student_name,material_title,status) VALUES (1,22,'طالب تجريبي','مذكرة مدرس','pending')`).run();
  const reqId = Number(ins.lastInsertRowid);
  const bad = await call('A1', 'POST', `/api/admin/platform/print-requests/${reqId}/prepare-print`,
    { print_file_key: '../secret.pdf', print_file_size: 10 });
  assert.equal(bad.status, 400, 'print copy key must stay inside storage');
  const ok = await call('A1', 'POST', `/api/admin/platform/print-requests/${reqId}/prepare-print`,
    { print_file_key: 'materials/print-copy-22.pdf', print_file_size: 12345 });
  assert.equal(ok.status, 200, JSON.stringify(await ok.clone().json()));
  const mat = db.prepare(`SELECT file_key,print_file_key,print_file_size FROM materials WHERE id=22`).get();
  assert.equal(mat.file_key, 'materials/teacher-note.pdf', 'original untouched for students');
  assert.equal(mat.print_file_key, 'materials/print-copy-22.pdf');
  assert.equal(mat.print_file_size, 12345);
  const list = await (await call('A1', 'GET', '/api/admin/platform/print-requests')).json();
  const listed = list.requests.find((r) => r.id === reqId);
  assert.equal(listed.print_file_key, 'materials/print-copy-22.pdf');
  const sent = await call('A1', 'POST', `/api/admin/platform/print-requests/${reqId}/send-link`,
    { sent_to_name: 'مكتبة الأكاديمية', sent_to_whatsapp: '201000000002' });
  const sentBody = await sent.json();
  assert.equal(sentBody.print_optimized, true);
  assert.equal(sentBody.print_file_size, 12345);
  const realFetch = globalThis.fetch;
  env.GITHUB_STORAGE_TOKEN = 'test-only';
  const fetched = [];
  globalThis.fetch = async (input, init) => {
    const target = String(input && input.url ? input.url : input);
    if (target.includes('api.github.com')) {
      fetched.push(decodeURIComponent(target));
      return new Response('%PDF-small-copy', { status: 200, headers: { 'Content-Type': 'application/pdf', 'Content-Length': '15' } });
    }
    return realFetch(input, init);
  };
  try {
    const bytes = await worker.fetch(new Request(sentBody.url, { method: 'POST', headers: {
      'user-agent': 'LibraryBrowser/1.0', 'CF-Connecting-IP': '203.0.113.10', 'X-ZM-Print-Bytes': '1' } }), env, ctx);
    assert.equal(bytes.status, 200);
    assert.equal(await bytes.text(), '%PDF-small-copy');
    assert.ok(fetched.some((u) => u.includes('print-copy-22.pdf')), 'link streams the compressed copy');
    assert.ok(!fetched.some((u) => u.includes('teacher-note.pdf')), 'original is not streamed to the library');
  } finally {
    globalThis.fetch = realFetch;
    delete env.GITHUB_STORAGE_TOKEN;
  }
});

test('admin and teacher uploads auto-prepare the compressed print copy', () => {
  const admin = fs.readFileSync(new URL('../admin.html', import.meta.url), 'utf8');
  const teacher = fs.readFileSync(new URL('../teacher.html', import.meta.url), 'utf8');
  const asset = fs.readFileSync(new URL('../assets/zm-print-optimize.js', import.meta.url), 'utf8');
  assert.ok(admin.includes('queuePrintCopyPreparation'), 'pending requests prepare in background');
  assert.ok(admin.includes('/prepare-print'));
  assert.ok(admin.includes('بيتصغّر ملف الطباعة تلقائيًا'));
  assert.ok(admin.includes('print_file_key=uploaded.file_key') || admin.includes('body.print_file_key=puploaded.file_key'));
  assert.ok(teacher.includes("form.append('print_file'"), 'teacher upload carries the print copy');
  assert.ok(asset.includes('makePrintCopy'));
  assert.ok(asset.includes('grayscale'), 'big colour notes fall back to black-and-white print copy');
});
