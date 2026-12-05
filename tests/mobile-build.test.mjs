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

test('mobile CI builds Android APK and compiles iOS simulator app', () => {
  const workflow = read('.github/workflows/mobile-build.yml');
  assert.match(workflow, /assembleDebug/);
  assert.match(workflow, /xcodebuild/);
  assert.match(workflow, /upload-artifact@v4/);\n  assert.match(workflow, /zm-academy-admin-android-debug/);\n  assert.match(workflow, /prepare-admin-mobile\.mjs/);
});

test('mobile API origins are explicitly allowlisted without wildcard CORS', () => {
  const workerConfig = read('wrangler.toml');
  assert.match(workerConfig, /https:\/\/localhost/);
  assert.match(workerConfig, /capacitor:\/\/localhost/);
  assert.doesNotMatch(workerConfig, /ALLOWED_ORIGINS\s*=\s*"\*"/);
});

test('Android build registers an encrypted native password manager', () => {
  const script = read('scripts/secure-android.mjs');
  assert.match(script, /ZMPasswordManagerPlugin/);
  assert.match(script, /AndroidKeyStore/);
  assert.match(script, /AES\\/GCM\\/NoPadding/);
  const manager = read('password-manager.js');
  assert.match(manager, /zm_password_save_consent/);
  assert.match(manager, /zmGetLoginCredential/);
});

test('standalone admin APK has a separate app identity and opens admin login', () => {
  const script = read('scripts/prepare-admin-mobile.mjs');
  assert.match(script, /com\\.zmacademy\\.admin/);
  assert.match(script, /admin\\.html/);
});
