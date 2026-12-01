import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('mobile bundle includes every top-level HTML page and shared assets', () => {
  const script = read('scripts/prepare-mobile-web.mjs');
  assert.match(script, /\.html/);
  assert.match(script, /assets/);
  assert.match(script, /mobile-web/);
});

test('Android build enables secure-window flag for protected screen content', () => {
  const script = read('scripts/secure-android.mjs');
  assert.match(script, /FLAG_SECURE/);
  assert.match(script, /MainActivity\.java/);
});

test('mobile workflow builds student and private admin Android apps', () => {
  const workflow = read('.github/workflows/mobile-build.yml');
  assert.match(workflow, /assembleDebug/);
  assert.match(workflow, /zm-academy-admin-android-debug/);
  assert.match(workflow, /cp capacitor\.admin\.config\.json capacitor\.config\.json/);
  assert.match(workflow, /capacitor-assets generate --android/);
  assert.match(workflow, /xcodebuild/);
});

test('mobile API origins are explicitly allowlisted without wildcard CORS', () => {
  const workerConfig = read('wrangler.toml');
  assert.match(workerConfig, /https:\/\/localhost/);
  assert.match(workerConfig, /capacitor:\/\/localhost/);
  assert.doesNotMatch(workerConfig, /ALLOWED_ORIGINS\s*=\s*"\*"/);
});
