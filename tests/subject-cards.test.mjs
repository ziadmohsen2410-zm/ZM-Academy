// The homepage subject cards render from the subjects table, so a subject added in the admin
// panel appears on the site. These tests hold two things still: the markup the renderer produces
// for today's subjects is exactly the markup the page already ships (the card must look the same),
// and the page only rewrites the stage cards, never the reviews card or anything else.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import '../assets/subject-cards.js';

const cards = globalThis.ZmSubjectCards;
const read = (name) => fs.readFileSync(path.join(process.cwd(), name), 'utf8');
const home = read('index.html');
const worker = read('worker.js');

const TODAY = [
  { grade: 'الصف الأول الثانوي', name: 'الفلسفة والمنطق' },
  { grade: 'الصف الثاني الثانوي', name: 'علم النفس والاجتماع' },
];

test('the renderer produces exactly the markup the homepage already ships', () => {
  assert.ok(cards, 'the subject card module loads');
  for (const subject of TODAY) {
    const rendered = cards.rowHtml(subject);
    assert.ok(home.includes(rendered), 'index.html carries this exact row: ' + rendered);
    assert.ok(rendered.startsWith('<a class="stage-subject" href="./'), 'today\'s subjects keep their page link: ' + rendered);
  }
});

test('a subject without a page renders as the same card without a dead link', () => {
  const rendered = cards.rowHtml({ grade: 'الصف الثالث الثانوي', name: 'الفلسفة' });
  assert.ok(rendered.startsWith('<div class="stage-subject">'), rendered);
  assert.ok(!rendered.includes('href'), rendered);
  assert.ok(rendered.includes('الفلسفة') && rendered.includes('الصف الثالث الثانوي'));
});

test('subject text is escaped before it reaches the page', () => {
  const rendered = cards.rowHtml({ grade: '<b>x</b>', name: 'a"b&c' });
  assert.ok(rendered.includes('&lt;b&gt;x&lt;/b&gt;'), rendered);
  assert.ok(rendered.includes('a&quot;b&amp;c'), rendered);
  assert.ok(!rendered.includes('<b>x</b>'));
});

test('grades land in the right stage card and keep the taught order', () => {
  assert.equal(cards.stageFor('الصف الأول الثانوي'), 'secondary');
  assert.equal(cards.stageFor('الصف الثالث الثانوي'), 'secondary');
  assert.equal(cards.stageFor('الصف السادس الابتدائي'), 'primary');
  assert.equal(cards.stageFor('الصف الثالث الإعدادي'), 'prep');
  assert.equal(cards.stageFor('Preview'), '');
  const grouped = cards.group([
    { grade: 'الصف الثالث الثانوي', name: 'ب' },
    { grade: 'الصف الثاني الثانوي', name: 'علم النفس والاجتماع' },
    { grade: 'الصف الأول الثانوي', name: 'الفلسفة والمنطق' },
    { grade: 'Preview', name: 'مادة تجريبية' },
  ]);
  assert.deepEqual(grouped.secondary.map((s) => s.grade), ['الصف الأول الثانوي', 'الصف الثاني الثانوي', 'الصف الثالث الثانوي']);
  assert.equal(grouped.primary.length + grouped.prep.length, 0, 'a grade with no stage is not forced into a card');
});

test('the homepage loads the module and rewrites only the stage cards', () => {
  assert.ok(home.includes('<script src="./assets/subject-cards.js?v=1"></script>'), 'the module is loaded');
  assert.ok(home.includes("fetch(API+'/api/public/subjects'"), 'the page reads the subjects feed');
  assert.ok(home.includes("card.querySelectorAll('.stage-subject').forEach(node=>node.remove())"), 'existing rows are replaced, not duplicated');
  assert.ok(home.includes("/الابتدائية/.test(title)") && home.includes("/الإعدادية/.test(title)") && home.includes("/الثانوية/.test(title)"), 'only the three stage cards are targeted');
  assert.ok(home.includes('if(!rows.length)return;'), 'a stage with no subjects keeps the static markup');
  const before = home.slice(home.indexOf('<section id="subjects">'), home.indexOf('<section id="why">'));
  assert.ok(before.includes('href="./philosophy-logic-1sec.html"'), 'the static rows stay in the page as the fallback');
});

test('the worker exposes the public subjects feed from the same table the admin writes', () => {
  const route = worker.slice(worker.indexOf('path === "/api/public/subjects"'), worker.indexOf('path === "/api/public/subjects"') + 600);
  assert.ok(route.length > 0, 'the public subjects route exists');
  assert.ok(route.includes('FROM subjects'), route);
  assert.ok(route.includes('archived_subjects'), 'archived subjects stay off the public feed');
  assert.ok(route.includes('success: true, subjects'), route);
});

test('the worker exposes the teacher gallery routes the admin screen calls', () => {
  assert.ok(worker.includes("path.startsWith('/api/admin/platform/teacher-directory')"), 'the gallery block exists');
  assert.ok(worker.includes("path === '/api/admin/platform/teacher-directory/photo'"), 'photo upload route exists');
  assert.ok(worker.includes("const galleryMatch = path.match(/^\\/api\\/admin\\/platform\\/teacher-directory\\/(\\d+)$/)"), 'single entry route exists');
  const block = worker.slice(worker.indexOf("path.startsWith('/api/admin/platform/teacher-directory')"));
  const body = block.slice(0, block.indexOf('return reply(request,env,{success:false,error:\'Not found\'},404);'));
  assert.ok(body.includes("if (method === 'GET')"), 'list');
  assert.ok(body.includes("if (method === 'POST')"), 'add');
  assert.ok(body.includes("method === 'PATCH' || method === 'PUT'"), 'edit');
  assert.ok(body.includes("if (method === 'DELETE')"), 'hide');
  assert.ok(/UPDATE academy_teacher_profiles SET is_active=0 WHERE id=\?/.test(body), 'hiding keeps the row');
  assert.ok(body.includes("hasPerm(admin.role,'roles')") && body.includes("hasPerm(admin.role,'content')"), 'the gallery respects admin permissions');
  assert.ok(body.includes('uploadToGitHub(env, bytes'), 'the photo goes through the existing storage path');
  assert.ok(body.includes("photo_url:photoUrl"), 'the upload returns the media url the screen saves');
});
