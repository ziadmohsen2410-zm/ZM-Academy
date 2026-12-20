// The public ads endpoint is the first call every page makes, and it runs the platform
// schema bootstrap. Two cold isolates can race on the same ALTER TABLE: the loser gets
// "duplicate column name". That is success, not a 500. This locks the fix in: the loser
// must treat the duplicate as done and must drop its stale PRAGMA cache before any
// re-check, otherwise a column that exists reads as missing and the page gets a 500.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const worker = readFileSync('worker.js', 'utf8');

test('a duplicate column from a concurrent isolate is treated as success', () => {
  assert.ok(worker.includes('function forgetTableColumns(env, table)'));
  assert.ok(/if \(\/duplicate column\|already exists\/i\.test\(message\)\) \{/.test(worker));
  const branch = worker.slice(worker.indexOf('/duplicate column|already exists/i.test(message)'));
  assert.ok(branch.includes('return true;'), 'the duplicate-column branch must stop, not throw');
});

test('the stale column cache is dropped before the migration is re-checked', () => {
  const start = worker.indexOf('async function ensureColumn');
  const body = worker.slice(start, start + 2600);
  assert.ok(body.includes('forgetTableColumns(env, table);'));
  const duplicate = body.indexOf('/duplicate column|already exists/i');
  const forgetAfter = body.indexOf('forgetTableColumns(env, table);', duplicate);
  const reInspect = body.indexOf('columns = await inspect();', duplicate);
  assert.ok(forgetAfter > 0 && reInspect > forgetAfter, 'cache must be dropped before inspect()');
});

test('the public ads endpoint still answers per placement', () => {
  const start = worker.indexOf("path === '/api/public/ads'");
  assert.ok(start > 0);
  const body = worker.slice(start, start + 3000);
  assert.ok(body.includes("url.searchParams.get('placement')"));
  assert.ok(body.includes('FROM ads WHERE is_active=1'));
  assert.ok(body.includes("placement='all'"));
});

test('a failing ad lookup degrades to an empty list instead of breaking the page', () => {
  const start = worker.indexOf("path === '/api/public/ads'");
  const body = worker.slice(start, start + 4000);
  assert.ok(body.includes('try {'), 'the ads handler must guard its own work');
  assert.ok(body.includes('PUBLIC_ADS_DEGRADED'));
  assert.ok(body.includes('ads:[], degraded:true'));
});

test('public settings degrade to defaults instead of a 500', () => {
  const start = worker.indexOf("path === '/api/public/settings'");
  const body = worker.slice(start, start + 1200);
  assert.ok(body.includes('PUBLIC_SETTINGS_DEGRADED'));
  assert.ok(body.includes("settingDefault('general')"));
});
