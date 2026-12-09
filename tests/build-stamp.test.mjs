// The page build stamp, version.json and the admin build id must always agree. A page
// stamp older than version.json makes an installed app reload once after every deploy;
// a stamp newer than version.json means the app never notices a deploy at all.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const version = JSON.parse(readFileSync('version.json', 'utf8')).build;

for (const page of ['student.html', 'admin.html', 'parent.html']) {
  test(`${page} carries the current build stamp`, () => {
    const html = readFileSync(page, 'utf8');
    const stamp = html.match(/window\.ZM_WEB_BUILD='([^']+)'/);
    assert.ok(stamp, `${page} has no ZM_WEB_BUILD stamp`);
    assert.equal(stamp[1], version);
  });
}

test('admin.html ADMIN_BUILD_ID matches version.json', () => {
  const html = readFileSync('admin.html', 'utf8');
  const stamp = html.match(/ADMIN_BUILD_ID='([^']+)'/);
  assert.ok(stamp);
  assert.equal(stamp[1], version);
});
