import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('inner student pages clear the phone status bar', () => {
  const css = read('social-pages.css');
  // الصفحة نفسها لازم تنزل تحت شريط الحالة، والهيدر اللاصق يقف تحته مش تحته بالمعنى التاني.
  assert.match(css, /body\{padding-top:env\(safe-area-inset-top,0px\)\}/);
  assert.match(css, /\.top\{[^}]*top:calc\(8px \+ env\(safe-area-inset-top,0px\)\)/);
  assert.match(css, /\.side\{[^}]*top:calc\(84px \+ env\(safe-area-inset-top,0px\)\)/);
  assert.match(css, /\.top\{top:calc\(4px \+ env\(safe-area-inset-top,0px\)\)\}/);
});

test('the admin app bar and drawer respect the status bar', () => {
  const admin = read('admin.html');
  assert.match(admin, /\.mobile-bar\{display:none;position:sticky;top:env\(safe-area-inset-top,0px\)/);
  assert.match(admin, /\.sidebar\{position:fixed;top:0;right:0;bottom:0;width:min\(320px,86vw\);height:100vh;z-index:80;padding-top:calc\(18px \+ env\(safe-area-inset-top,0px\)\)/);
});

test('every page that draws its own top edge handles the inset', () => {
  // Only real pages: the Search Console verification file also ends in .html but is plain text.
  const pages = readdirSync(new URL('../', import.meta.url)).filter((f) => f.endsWith('.html')).filter((f) => /<html/i.test(read(f)));
  const covered = new Set(['index.html', 'parent.html', 'student.html', 'apps.html', 'admin.html']);
  const missing = [];
  for (const page of pages) {
    if (covered.has(page)) continue;
    const src = read(page);
    const linked = /zm-future-theme\.css|social-pages\.css/.test(src);
    const inline = /safe-area-inset-top/.test(src);
    if (!linked && !inline) missing.push(page);
  }
  assert.deepEqual(missing, [], 'these pages would draw their header under the status bar: ' + missing.join(', '));
});
