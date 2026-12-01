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
  assert.doesNotMatch([student, teacher, parent, admin].join('\\n'), /localStorage\\.setItem\\([^\\n]*(?:password|passwd)/i);
});
