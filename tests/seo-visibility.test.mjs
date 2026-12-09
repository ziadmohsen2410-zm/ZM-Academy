// What search engines are allowed to see, and what they are told about the academy.
// Private screens are noindex, the sitemap carries only real public pages, the homepage
// carries one brand string, an Arabic description, the phone number as static links and
// structured data that names the organisation and the number.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (file) => fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const SITE = 'https://ziadmohsen2410-zm.github.io/ZM-Academy/';

const PRIVATE = [
  'admin.html', 'admin-stub.html', 'student.html', 'parent.html', 'app.html',
  'teacher.html', 'teacher-management.html', 'social-admin.html', 'social-inbox.html',
  'feed.html', 'messages.html', 'materials.html', 'orders.html', 'progress.html',
  'settings.html', 'subjects.html', 'certificate.html', 'welcome.html', 'teachers.html',
  'offline.html',
];

// admin-stub.html is a local-only scratch screen kept out of the repository by .gitignore,
// so it is missing from a clean checkout. Check every private screen that ships, and fail
// if the set shrinks, so a page cannot quietly drop out of the coverage.
test('every private screen tells search engines to stay out', () => {
  const present = PRIVATE.filter((file) => fs.existsSync(new URL('../' + file, import.meta.url)));
  assert.ok(present.length >= PRIVATE.length - 1, 'every private screen that ships is checked');
  for (const file of present) {
    const html = read(file);
    assert.match(html, /<meta name="robots" content="noindex,nofollow">/, file + ' must be noindex');
  }
});

test('the pages that are meant to be found are not noindexed', () => {
  for (const file of ['index.html', 'apps.html', 'register.html', 'login.html']) {
    assert.doesNotMatch(read(file), /name="robots"[^>]*noindex/, file + ' must stay indexable');
  }
});

test('the sitemap lists public pages only', () => {
  const sitemap = read('sitemap.xml');
  const urls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  assert.ok(urls.length > 0);
  for (const url of urls) {
    assert.ok(url.startsWith(SITE), 'every entry lives under the site: ' + url);
    const page = url.slice(SITE.length) || 'index.html';
    const privatePage = /^(admin|student|parent|teacher|social|feed|messages|materials|orders|progress|settings|subjects|certificate|welcome|offline)/.test(page) || page === 'app.html';
    assert.ok(!privatePage, 'a private page must not be in the sitemap: ' + url);
    assert.match(read(page), /<title>/, page + ' is a real page');
  }
  assert.ok(urls.includes(SITE), 'the homepage is in the sitemap');
  assert.ok(urls.includes(SITE + 'apps.html'), 'the apps page is in the sitemap');
});

test('robots.txt still points at the sitemap and allows the site', () => {
  const robots = read('robots.txt');
  assert.match(robots, /User-agent: \*/);
  assert.match(robots, /Allow: \//);
  assert.ok(robots.includes(SITE + 'sitemap.xml'));
});

test('the homepage carries one brand string and an Arabic description', () => {
  const html = read('index.html');
  assert.match(html, /<title>ZM Academy \| الأستاذ زياد محسن<\/title>/);
  assert.match(html, /<meta property="og:site_name" content="ZM Academy">/);
  const description = (html.match(/<meta name="description" content="([^"]+)">/) || [])[1] || '';
  assert.ok(description.length > 60 && description.length <= 200, 'description must be useful and not truncated: ' + description.length);
  assert.match(description, /فلسفة/);
  assert.match(description, /علم النفس/);
  assert.equal(description, (html.match(/<meta property="og:description" content="([^"]+)">/) || [])[1], 'the two descriptions agree');
});

test('the homepage carries the number as plain links a crawler can read', () => {
  const html = read('index.html');
  assert.match(html, /href="tel:\+201115336341"/);
  assert.match(html, /href="https:\/\/wa\.me\/201115336341"/);
});

test('structured data names the organisation, the site and the number', () => {
  const html = read('index.html');
  const blocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.equal(blocks.length, 1, 'one structured-data block');
  const data = JSON.parse(blocks[0]);
  const graph = data['@graph'] || [];
  const org = graph.find((node) => node['@type'] === 'EducationalOrganization');
  const site = graph.find((node) => node['@type'] === 'WebSite');
  assert.ok(org && site, 'both nodes are present');
  assert.equal(org.telephone, '+201115336341');
  assert.equal(org.name, 'ZM Academy');
  assert.equal(org.url, SITE);
  assert.equal(site.url, SITE);
  assert.equal(site.name, 'ZM Academy');
  assert.equal(site.inLanguage, 'ar');
  assert.equal(site.publisher['@id'], org['@id']);
});

// The two subject-and-grade pages are the pages a student searching for the material lands on.
// Each one has to stand on its own: its own Arabic title and description, its own structured
// data, the number as plain links, and an empty, hidden slot where the price goes once Ziad sets it.
const SUBJECTS = [
  { file: 'philosophy-logic-1sec.html', grade: 'الصف الأول الثانوي', subject: 'الفلسفة والمنطق' },
  { file: 'psychology-sociology-2sec.html', grade: 'الصف الثاني الثانوي', subject: 'علم النفس والاجتماع' },
];

test('each subject page is a complete public page for one material and grade', () => {
  for (const { file, grade, subject } of SUBJECTS) {
    const html = read(file);
    assert.doesNotMatch(html, /name="robots"[^>]*noindex/, file + ' is a public page');
    const title = (html.match(/<title>([^<]+)<\/title>/) || [])[1] || '';
    assert.ok(title.includes(subject) && title.includes(grade) && title.includes('ZM Academy'), file + ' title names the material, the grade and the academy: ' + title);
    assert.ok(html.includes('<link rel="canonical" href="' + SITE + file + '">'), file + ' has its own canonical');
    assert.match(html, /<meta property="og:site_name" content="ZM Academy">/);
    const description = (html.match(/<meta name="description" content="([^"]+)">/) || [])[1] || '';
    assert.ok(description.length > 60 && description.length <= 200, file + ' description length ' + description.length);
    assert.ok(description.includes(subject.split(' و')[0]), file + ' description names the material');
    assert.ok(description.includes(grade.replace(/^الصف /, '')), file + ' description names the grade');
    assert.equal(description, (html.match(/<meta property="og:description" content="([^"]+)">/) || [])[1], file + ' descriptions agree');
    assert.match(html, /href="tel:\+201115336341"/);
    assert.match(html, /href="https:\/\/wa\.me\/201115336341"/);
  }
});

test('each subject page carries Course structured data tied to the academy', () => {
  for (const { file, grade, subject } of SUBJECTS) {
    const html = read(file);
    const blocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    assert.equal(blocks.length, 1, file + ' has one structured-data block');
    const graph = JSON.parse(blocks[0])['@graph'] || [];
    const org = graph.find((node) => node['@type'] === 'EducationalOrganization');
    const course = graph.find((node) => node['@type'] === 'Course');
    assert.ok(org && course, file + ' describes the course and the organisation');
    assert.equal(org.telephone, '+201115336341');
    assert.equal(course.provider['@id'], org['@id'], file + ' course is provided by the academy');
    assert.equal(course.educationalLevel, grade);
    assert.equal(course.inLanguage, 'ar');
    assert.ok(course.name.includes(subject), file + ' course name names the material');
    assert.equal(course.url, SITE + file);
  }
});

test('the price and lesson slots are present, empty and hidden until Ziad fills them', () => {
  for (const { file } of SUBJECTS) {
    const html = read(file);
    assert.match(html, /id="priceSlot"[^>]*data-price=""[^>]*hidden/, file + ' has an empty hidden price slot');
    assert.match(html, /id="lessonSlot"[^>]*data-ready="false"[^>]*hidden/, file + ' has an empty hidden lesson slot');
    assert.doesNotMatch(html, /ج\.م|جنيه|\bEGP\b/, file + ' publishes no price yet');
  }
});

test('the subject pages are in the sitemap and linked from the homepage', () => {
  const sitemap = read('sitemap.xml');
  const home = read('index.html');
  for (const { file } of SUBJECTS) {
    assert.ok(sitemap.includes(SITE + file), file + ' is in the sitemap');
    assert.ok(home.includes('href="./' + file + '"'), file + ' is linked from the homepage');
  }
});
