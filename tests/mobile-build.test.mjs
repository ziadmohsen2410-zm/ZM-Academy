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
  assert.match(workflow, /upload-artifact@v4/);
  assert.match(workflow, /zm-academy-admin-android-debug/);
  assert.match(workflow, /prepare-admin-mobile\.mjs/);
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
  assert.match(script, /AES\/GCM\/NoPadding/);
  const manager = read('password-manager.js');
  assert.match(manager, /zm_password_save_consent/);
  assert.match(manager, /zmGetLoginCredential/);
});

test('standalone admin APK has a separate app identity and opens admin login', () => {
  const script = read('scripts/prepare-admin-mobile.mjs');
  assert.match(script, /com\.zmacademy\.admin/);
  assert.match(script, /admin\.html/);
});

test('Android hardware back walks the app history and only exits from home', () => {
  const script = read('scripts/android-back-handler.mjs');
  assert.match(script, /MainActivity\.java/);
  assert.match(script, /onBackPressed/);
  assert.match(script, /canGoBack\(\)/);
  assert.match(script, /window\.zmHardwareBack/);
  const workflow = read('.github/workflows/mobile-build.yml');
  assert.equal((workflow.match(/android-back-handler\.mjs/g) || []).length, 2, 'both the student and admin builds must get the back handler');
  const admin = read('admin.html');
  assert.match(admin, /window\.zmHardwareBack=function\(\)\{/);
  assert.match(admin, /if\(zmNavStack\.length\)\{ goBack\(\); return true; \}/);
});

test('each Android variant runs the back handler as its own command and checks the built APK', () => {
  const workflow = read('.github/workflows/mobile-build.yml');
  // لو اتحط في نفس السطر بيبقى argument لسكربت تاني ومبيتنفذش خالص، والبناء بينجح وهو ناقص.
  assert.doesNotMatch(workflow, /node scripts\/secure-android\.mjs[^\n]*android-back-handler/);
  assert.equal((workflow.match(/^\s+node scripts\/android-back-handler\.mjs\s*$/gm) || []).length, 2);
  assert.equal((workflow.match(/Verify the APK carries the Android back handler/g) || []).length, 2, 'both APK builds must prove the hook is inside the dex');
  assert.match(workflow, /unzip -p "\$APK" 'classes\*\.dex' \| grep -a -q 'zmHardwareBack'/);
});
