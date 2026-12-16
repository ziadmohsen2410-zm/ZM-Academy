// A teacher is an admin_users row but never a reviewer. The admin queue is resolved by role at
// send time, and the bell must apply the same rule on read: rows written before the rule existed
// still sat in a teacher's bell. This test also keeps the title list honest, so a new admin notice
// cannot slip past the read-time filter.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const worker = fs.readFileSync(new URL('../worker.js', import.meta.url), 'utf8');

const listBlock = (() => {
  const start = worker.indexOf('const ADMIN_QUEUE_TITLES = [');
  assert.ok(start > 0, 'the admin queue title list exists');
  return worker.slice(start, worker.indexOf('];', start));
})();
const listed = new Set([...listBlock.matchAll(/'([^']+)'/g)].map(m => m[1]));

test('every title notifyAdmins writes is in the admin queue list', () => {
  const callSites = [...worker.matchAll(/notifyAdmins\(env,\s*\{/g)];
  assert.ok(callSites.length >= 10, 'the call sites were found');
  const missing = [];
  for (const site of callSites) {
    const chunk = worker.slice(site.index, site.index + 900);
    const titlePart = chunk.match(/title:\s*([\s\S]*?)\s*,\s*body:/);
    if (!titlePart) continue;
    for (const literal of titlePart[1].matchAll(/'([^']+)'/g)) {
      // A title is an Arabic phrase; a bare comparison value such as 'approved' is not one.
      if (!literal[1].includes(' ')) continue;
      if (!listed.has(literal[1])) missing.push(literal[1]);
    }
  }
  assert.deepEqual(missing, [], 'admin notices missing from ADMIN_QUEUE_TITLES: ' + missing.join(' | '));
});

test('the teacher inbox drops admin queue rows and keeps the unread count honest', () => {
  assert.match(worker, /if\(userType==='admin'&&role==='teacher'\)\{[\s\S]{0,400}ADMIN_QUEUE_TITLES\.includes/);
  assert.match(worker, /teacherHiddenUnread/);
  assert.match(worker, /unread: Math\.max\(0, Number\(unread\?\.c\|\|0\)-teacherHiddenUnread\)/);
});

test('the send side still excludes the teacher role', () => {
  const fn = worker.slice(worker.indexOf('async function notifyAdmins('), worker.indexOf('async function notifyParentsOfStudent('));
  assert.match(fn, /String\(a\.role\|\|''\)!=='teacher'/);
  assert.match(fn, /!perm\|\|hasPerm\(a\.role,perm\)/);
});

test('no student or parent broadcast reaches a teacher bell', () => {
  const start = worker.indexOf("}else if(role==='teacher'){");
  assert.ok(start > 0, 'the teacher audience branch exists');
  const raw = worker.slice(start, worker.indexOf('}', worker.indexOf('audience=', start)) + 1);
  const branch = raw.split('\n').filter(line => !line.trim().startsWith('//')).join('\n');
  for (const value of ['all', 'students', 'parents', 'student', 'grade']) {
    assert.ok(!new RegExp(`'${value}'`).test(branch), `the teacher audience must not read '${value}'`);
  }
  assert.match(branch, /audience_type='teachers'/);
});
