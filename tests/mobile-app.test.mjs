import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('unified mobile entry routes to the existing role-specific authentication pages', () => {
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

test('Capacitor configuration uses the existing site root as bundled web assets', () => {
  const config = JSON.parse(read('capacitor.config.json'));
  assert.equal(config.appId, 'com.zmacademy.app');
  assert.equal(config.appName, 'ZM Academy');
  assert.equal(config.webDir, 'mobile-web');
});
