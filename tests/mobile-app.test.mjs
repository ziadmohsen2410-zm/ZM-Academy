import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('unified mobile entry routes to existing role-specific authentication pages', () => {
  const app = read('app.html');
  assert.match(app, /href="\.\/login\.html"/);
  assert.match(app, /href="\.\/teacher\.html"/);
  assert.match(app, /href="\.\/parent\.html"/);
  assert.match(app, /href="\.\/admin\.html"/);
  assert.match(app, /الخادم يتحقق من الحساب/);
});

test('native Capacitor launch preserves the full academy homepage as the app home', () => {
  const index = read('index.html');
  assert.doesNotMatch(index, /location\.replace\("\.\/app\.html"\)/);
  assert.match(index, /href="teacher\.html"/);
  assert.match(index, /href="parent\.html"/);
});

test('student and private admin apps use separate Android package identities', () => {
  const student = JSON.parse(read('capacitor.config.json'));
  const admin = JSON.parse(read('capacitor.admin.config.json'));
  assert.equal(student.appId, 'com.zmacademy.app');
  assert.equal(admin.appId, 'com.zmacademy.admin');
  assert.equal(admin.webDir, 'mobile-admin-web');
});

test('private admin bundle starts at the administration page', () => {
  const script = read('scripts/prepare-admin-mobile-web.mjs');
  assert.match(script, /admin\.html/);
  assert.match(script, /mobile-admin-web/);
});

test('approved academy logo is used as the native icon source', () => {
  const script = read('scripts/prepare-mobile-icons.mjs');
  assert.match(script, /assets\/academy-logo\.jpg/);
  assert.match(script, /assets\/icon\.png/);
});


test('all role login fields expose standard password-manager autofill hints', () => {
  const student = read('login.html');
  const teacher = read('teacher.html');
  const parent = read('parent.html');
  const admin = read('admin.html');
  for (const page of [student, teacher, parent, admin]) {
    assert.match(page, /autocomplete="username"/);
    assert.match(page, /autocomplete="current-password"/);
    assert.match(page, /name="username"/);
    assert.match(page, /name="password"/);
  }
  assert.match(student, /<form id="loginForm" autocomplete="on"/);
  assert.match(teacher, /<form id="teacherLoginForm" autocomplete="on"/);
  assert.match(admin, /<form id="adminLoginForm" autocomplete="on"/);
  assert.match(parent, /<form id="parentLoginForm" autocomplete="on"/);
  assert.match(teacher, /id="login" type="submit"/);
  assert.match(admin, /id="loginBtn" type="submit"/);
  assert.match(parent, /id="loginBtn" type="submit"/);
});


test('Android apps apply native system-bar insets instead of allowing edge-to-edge overlap', () => {
  const script = read('scripts/secure-android.mjs');
  assert.ok(script.includes('WindowCompat.setDecorFitsSystemWindows(window, false)'));
  assert.ok(script.includes('WindowInsetsCompat.Type.systemBars()'));
  assert.ok(script.includes('initialTop + bars.top'));
  assert.ok(script.includes('ZM_SYSTEM_BAR_INSETS'));
});

test('homepage teacher directory loads active teacher profiles from the public API', () => {
  const home = read('index.html');
  assert.ok(home.includes('id="teachers"'));
  assert.ok(home.includes('/api/public/teachers'));
  assert.ok(home.includes('teacherDirectoryGrid'));
  assert.ok(home.includes('photo_url'));
});

test('admin teacher gallery controls use protected endpoints and the homepage gallery is dynamic', () => {
  const admin = read('admin.html');
  const worker = read('worker.js');
  const home = read('index.html');
  assert.match(admin, /id="sec-teacher-gallery"/);
  assert.match(admin, /api\/admin\/platform\/teacher-directory/);
  assert.match(worker, /path==='\/api\/admin\/platform\/teacher-directory'/);
  assert.match(worker, /admin_override/);
  assert.match(home, /id="heroTeacherGallery"/);
  assert.match(home, /id="teacherDirectoryGrid"/);
  assert.doesNotMatch(home, /class="portrait" src="data:image/);
});
