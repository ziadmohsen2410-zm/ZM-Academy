// The cron handler is the one piece of the worker that nothing else exercises: it has no
// request, so a mistake in it waits for a five-minute tick and then shows up as a silent
// non-send. This runs it against a fake database and fails the build if it errors, if it
// stops claiming the due row, or if it stops marking that row sent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../worker.js', import.meta.url), 'utf8');
const worker = (await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`)).default;

function fakeEnv(dueRows) {
  const calls = [];
  const prepare = (sql) => {
    const statement = {
      sql,
      args: [],
      bind(...args) { statement.args = args; return statement; },
      async run() {
        calls.push({ sql, args: statement.args });
        return { meta: { changes: /UPDATE notifications SET sent_at=\?/.test(sql) ? 1 : 0 } };
      },
      async all() {
        calls.push({ sql, args: statement.args });
        if (/FROM notifications WHERE sent_at IS NULL/.test(sql)) return { results: dueRows };
        return { results: [] };
      },
      async first() { calls.push({ sql, args: statement.args }); return null; },
    };
    return statement;
  };
  const env = {
    DB: { prepare, batch: async (list) => list.map(() => ({ meta: { changes: 0 } })), exec: async () => ({}) },
    FCM_ENABLED: '0',
  };
  return { env, calls };
}

const dueRow = {
  id: 42,
  title: 'إشعار مجدول',
  body: 'نص الإشعار',
  type: 'general',
  audience_type: 'student',
  audience_value: '7',
  is_important: 0,
  sent_attempts: 0,
};

test('the cron sends a due broadcast and records a clean run', async () => {
  const { env, calls } = fakeEnv([dueRow]);
  await worker.scheduled({ scheduledTime: Date.now(), cron: '*/5 * * * *' }, env, { waitUntil() {} });

  const heartbeat = calls.find((call) => /INSERT INTO cron_runs/.test(call.sql));
  assert.ok(heartbeat, 'every cron run must leave a heartbeat row');
  assert.equal(heartbeat.args[0], 'scheduled', `the run failed: ${heartbeat.args[2]}`);
  assert.equal(Number(heartbeat.args[1]), 1, 'the run must count the due row');

  const claim = calls.find((call) => /UPDATE notifications SET sent_at=\? WHERE id=\? AND sent_at IS NULL/.test(call.sql));
  assert.ok(claim, 'the due row must be claimed so two runs cannot send it twice');
  assert.match(String(claim.args[0]), /^\d{4}-\d{2}-\d{2}T/, 'the claim must stamp a real timestamp');
  assert.equal(Number(claim.args[1]), 42);
});

test('a run with nothing due still reports clean and claims nothing', async () => {
  const { env, calls } = fakeEnv([]);
  await worker.scheduled({ scheduledTime: Date.now(), cron: '*/5 * * * *' }, env, { waitUntil() {} });
  const heartbeat = calls.find((call) => /INSERT INTO cron_runs/.test(call.sql));
  assert.equal(heartbeat.args[0], 'scheduled', `the run failed: ${heartbeat.args[2]}`);
  assert.equal(Number(heartbeat.args[1]), 0);
  assert.ok(!calls.some((call) => /UPDATE notifications SET sent_at/.test(call.sql)), 'nothing due means nothing claimed');
});

test('send now claims the row before it pushes, exactly like the cron', () => {
  const start = source.indexOf('send-now$/');
  assert.ok(start > 0, 'the send-now route must exist');
  const body = source.slice(start, start + 2400);
  const claim = body.indexOf('UPDATE notifications SET sent_at=? WHERE id=? AND sent_at IS NULL AND cancelled_at IS NULL');
  const push = body.indexOf('await pushBroadcast(');
  assert.ok(claim > 0, 'send now must claim the row');
  assert.ok(push > claim, 'the claim must come before anything is delivered');
  assert.ok(body.indexOf("action:'notification.send_now'") > push, 'a send now must be in the audit log');
});
