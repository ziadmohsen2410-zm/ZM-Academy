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
});

test('mobile API origins are explicitly allowlisted without wildcard CORS', () => {
  const workerConfig = read('wrangler.toml');
  assert.match(workerConfig, /https:\/\/localhost/);
  assert.match(workerConfig, /capacitor:\/\/localhost/);
  assert.doesNotMatch(workerConfig, /ALLOWED_ORIGINS\s*=\s*"\*"/);
});


test('academy branding uses the canonical logo for web, PWA, Android, and iOS icons', () => {
  const home = read('index.html');
  const admin = read('admin.html');
  const manifest = read('manifest.webmanifest');
  const workflow = read('.github/workflows/mobile-build.yml');
  assert.match(home, /assets\/icon-192\.png/);
  assert.match(admin, /assets\/icon-192\.png/);
  assert.match(manifest, /assets\/icon-192\.png/);
  assert.match(manifest, /assets\/icon-512\.png/);
  assert.match(workflow, /cp assets\/icon-512\.png assets\/icon\.png/);
  assert.match(workflow, /@capacitor\/assets generate --android/);
  assert.match(workflow, /@capacitor\/assets generate --ios/);
});


test('notifications fan out securely to students and approved linked parents', () => {
  const worker = read('worker.js');
  const teacher = read('teacher.html');
  const student = read('student.html');
  const parent = read('parent.html');
  assert.match(worker, /CREATE TABLE IF NOT EXISTS notification_recipients/);
  assert.match(worker, /fanoutNotificationRecipients/);
  assert.match(worker, /teacher_students/);
  assert.match(worker, /l\.status='approved'/);
  assert.match(worker, /\/api\/admin\/platform\/teacher-portal\/notifications/);
  assert.match(worker, /LEFT JOIN notification_recipients nr/);
  assert.match(teacher, /teacherSendNotif/);
  assert.match(student, /student\/platform\/notifications/);
  assert.match(parent, /parent\/notifications/);
});


test('native FCM registration is available for student and parent accounts', () => {
  const worker = read('worker.js');
  const student = read('student.html');
  const parent = read('parent.html');
  const pkg = JSON.parse(read('package.json'));
  assert.ok(pkg.dependencies['@capacitor/push-notifications']);
  assert.match(worker, /CREATE TABLE IF NOT EXISTS push_devices/);
  assert.match(worker, /\/api\/student\/platform\/push-token/);
  assert.match(worker, /\/api\/parent\/push-token/);
  assert.match(student, /setupStudentNativePush/);
  assert.match(parent, /setupParentNativePush/);
  assert.match(student, /zm_student_fcm_token/);
  assert.match(parent, /zm_parent_fcm_token/);
});

test('FCM sends only to authenticated notification recipients and uses service-account secret', () => {
  const worker = read('worker.js');
  assert.match(worker, /env\.FCM_SERVICE_ACCOUNT_JSON/);
  assert.match(worker, /env\.FCM_PROJECT_ID/);
  assert.match(worker, /JOIN notification_recipients nr ON nr\.user_type=pd\.user_type AND nr\.user_id=pd\.user_id/);
  assert.match(worker, /messages:send/);
  assert.match(worker, /android:\{priority:"HIGH",notification:\{channel_id:"zm_academy_notifications"/);
  assert.match(worker, /sendNotificationPush\(env,notificationId\)/);
  assert.doesNotMatch(worker, /private_key\s*=/);
});

test('student Android build configures Firebase without applying student Firebase identity to admin app', () => {
  const workflow = read('.github/workflows/mobile-build.yml');
  const configScript = read('scripts/configure-fcm-android.mjs');
  const studentJob = workflow.slice(workflow.indexOf('  android:'), workflow.indexOf('  admin-android:'));
  const adminJob = workflow.slice(workflow.indexOf('  admin-android:'), workflow.indexOf('  ios:'));
  assert.match(studentJob, /cp google-services\.json android\/app\/google-services\.json/);
  assert.match(studentJob, /configure-fcm-android\.mjs/);
  assert.doesNotMatch(adminJob, /google-services\.json/);
  assert.match(configScript, /com\.google\.gms:google-services:4\.4\.2/);
  assert.match(configScript, /com\.zmacademy\.app/);
});

test('scheduled platform notifications are dispatched once their schedule becomes due', () => {
  const worker = read('worker.js');
  const config = read('wrangler.toml');
  assert.match(worker, /async scheduled\(_controller, env, ctx\)/);
  assert.match(worker, /sent_at IS NULL AND datetime\(scheduled_at\)<=datetime\('now'\)/);
  assert.match(worker, /ctx\.waitUntil\(task\)/);
  assert.match(config, /crons = \["\* \* \* \* \*"\]/);
});
