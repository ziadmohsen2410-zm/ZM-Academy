// A teacher's card is how a student signing up picks a teacher, so the card always stays in the
// directory. What is optional is its content: the panel asks the teacher to add a photo and a
// short bio, remembers "no photo", and a missing photo renders as a clean text card.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const worker = fs.readFileSync(new URL('../worker.js', import.meta.url), 'utf8');
const admin = fs.readFileSync(new URL('../admin.html', import.meta.url), 'utf8');
const teacher = fs.readFileSync(new URL('../teacher.html', import.meta.url), 'utf8');
const index = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');

const sliceBetween = (text, start, end) => text.slice(text.indexOf(start), text.indexOf(end));

test('the public directory lists every active teacher, whatever the card request says', () => {
  const route = sliceBetween(worker, 'if (method === "GET" && path === "/api/public/teachers")', 'if (method === "GET" && path === "/api/teacher/subjects")');
  assert.match(route, /FROM academy_teacher_profiles WHERE is_active=1/);
  assert.doesNotMatch(route, /card_request_status/, 'the ask never hides a card');
  assert.doesNotMatch(worker, /gallery_visible/, 'no visibility switch exists');
});

test('the panel can ask a linked teacher to complete the card, once', () => {
  const route = sliceBetween(worker, "const cardRequestMatch", "const galleryMatch");
  assert.match(route, /card-request\$/);
  assert.match(route, /المدرس ده مش مربوط بحساب/, 'an unlinked teacher is named, not silently skipped');
  assert.match(route, /if \(askStatus === 'pending' && !force\)/, 'a pending ask is not sent twice');
  assert.match(route, /if \(askStatus === 'done' && !force\)/);
  assert.match(route, /card_request_status='pending',card_request_sent_at=datetime\('now'\)/);
  assert.match(route, /كمّل كارتك في دليل المدرسين/);
  assert.match(route, /لو مش عايز صورة/, 'the teacher is told the photo is optional');
});

test('a teacher can say no to the photo and the card stays', () => {
  const route = sliceBetween(worker, "path==='/api/admin/platform/teacher-portal/card-request'", "if(path.endsWith('/profile') && method==='PUT')");
  assert.match(route, /card_request_status='declined_photo'/);
  assert.match(route, /notifyAdmins/);
  assert.doesNotMatch(route, /is_active=0|DELETE FROM academy_teacher_profiles/, 'declining never removes the card');
});

test('adding a photo or a bio answers the request', () => {
  assert.match(worker, /UPDATE academy_teacher_profiles SET card_request_status='done',card_request_answered_at=datetime\('now'\) WHERE teacher_admin_id=\?/);
  assert.match(worker, /card_request_status=CASE WHEN card_request_status='done' OR TRIM\(\?\)<>'' THEN 'done'/);
});

test('the panel shows who completed the card and who declined the photo', () => {
  assert.match(admin, /function teacherCardState\(t\)\{/);
  assert.match(admin, /المدرس قال إنه مش عايز صورة، والكارت ظاهر باسمه ومواده/);
  assert.match(admin, /مستني رد المدرس على طلب تكملة الكارت/);
  assert.match(admin, /data-tg-cardask=/);
  assert.match(admin, /اطلب من المدرس يكمّل كارتة/);
});

test('the teacher portal offers the ask with both answers', () => {
  assert.match(teacher, /id="cardRequestBox"/);
  assert.match(teacher, /id="cardRequestNoPhoto"/);
  assert.match(teacher, /answerCardRequest\('no_photo'\)/);
  assert.match(teacher, /loadCardRequest\(window\.__teacherProfileCache\)/);
});

test('a card without a photo is text only, with no placeholder avatar', () => {
  assert.match(index, /teacher-directory-card'\+\(photo\?'':' no-photo'\)/);
  assert.match(index, /\.teacher-directory-card\.no-photo\{/);
  assert.doesNotMatch(index, /charAt\(0\)\|\|'م'/, 'the initial-letter avatar is gone');
});
