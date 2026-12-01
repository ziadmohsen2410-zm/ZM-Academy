import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('unified mobile entry routes to the existing role-specific authentication pages', () => {
  const app = read('app.html');
  assert.match(app, /href="\.\/login\.html"/);
  assert.match(app, /href="\.\/teacher\.html"/);
  assert.match(app, /href="\.\/admin\.html"/);
  assert.match(app, /الخادم يتحقق من الحساب/);
});

test('native Capacitor launch opens the unified app entry without changing normal website visitors', () => {
  const index = read('index.html');
  assert.match(index, /Capacitor\.isNativePlatform\(\)/);
  assert.match(index, /location\.replace\("\.\/app\.html"\)/);
  assert.match(index, /isNativePlatform/);
});

test('Capacitor configuration uses the existing site root as bundled web assets', () => {
  const config = read('capacitor.config.json');
  assert.match(config, /appId:\s*'com\.zmacademy\.app'/);
  assert.match(config, /appName:\s*'ZM Academy'/);
  assert.match(config, /webDir:\s*'mobile-web'/);
});
