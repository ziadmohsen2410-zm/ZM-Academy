// Opening the app lands on the homepage so the person chooses a role. Nobody is sent straight
// into a portal by a default, and a logged-in student still reaches their own dashboard.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('the app entry is the homepage, not the student page', () => {
  const config = JSON.parse(read('capacitor.config.json'));
  assert.equal(config.server.url, 'https://ziadmohsen2410-zm.github.io/ZM-Academy/');
  assert.doesNotMatch(config.server.url, /student\.html/);
  assert.match(config.server.errorPath, /offline\.html/);
  const manifest = JSON.parse(read('manifest.webmanifest'));
  assert.equal(manifest.start_url, './', 'the installable app starts at the site root');
});

test('a visitor with no student session is sent to the homepage to choose a role', () => {
  const student = read('student.html');
  assert.match(student, /if\(!token\)location\.replace\("\.\/index\.html"/);
  assert.doesNotMatch(student, /if\(!token\)location\.replace\("\.\/login\.html"/);
});

test('the homepage offers each role and never redirects a visitor into a portal', () => {
  const index = read('index.html');
  for (const target of ['./teacher.html', './parent.html', './login.html', './register.html']) {
    assert.ok(index.includes('href="' + target + '"'), 'the homepage links to ' + target);
  }
  assert.doesNotMatch(index, /location\.replace\(['"]\.\/(student|teacher|parent|admin)\.html/, 'the homepage does not bounce anyone to a portal');
});
