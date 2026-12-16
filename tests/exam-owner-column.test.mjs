// The owner column is added by a helper that lives outside the request handler. That helper once
// called the handler's own ensureColumn, which is not in scope there: the call threw, the catch
// swallowed it, the column was never added, and every query that reads it failed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const worker = fs.readFileSync(new URL('../worker.js', import.meta.url), 'utf8');
const start = worker.indexOf('async function ensureExamOwnerColumn(env){');
assert.ok(start > 0, 'the helper exists');
const helper = worker.slice(start, worker.indexOf('\n}', start));

test('the helper checks and alters the column on its own', () => {
  assert.match(helper, /pragma_table_info\('exams'\)/, 'it inspects the live table');
  assert.match(helper, /ALTER TABLE exams ADD COLUMN owner_teacher_profile_id INTEGER/);
  assert.match(helper, /duplicate column/i, 'a concurrent add is not a failure');
  assert.doesNotMatch(helper, /ensureColumn\(/, 'it does not depend on the handler-scoped helper');
});

test('the routes that read the column ensure it first', () => {
  assert.match(worker, /path==='\/api\/student\/platform\/exams'\) \{\n\s+await ensureExamOwnerColumn\(env\);/);
  assert.match(worker, /if \(!await ensureExamOwnerColumn\(env\)\) return reply\(request,env,\{success:false/);
});
