#!/usr/bin/env node
// Read-only: what the last broadcasts actually did, and who could receive them.
// Prints the broadcast rows, the per-user bell rows written in the last two hours, and
// how many students and parents a send would reach.
//
// usage: CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_API_TOKEN=... node scripts/notification-audit.mjs
import { readFileSync } from 'node:fs';

const API = 'https://api.cloudflare.com/client/v4';

function databaseId() {
  const toml = readFileSync('wrangler.toml', 'utf8');
  const match = toml.match(/^database_id\s*=\s*"([^"]+)"/m);
  if (!match) throw new Error('wrangler.toml has no database_id.');
  return match[1];
}

async function query(accountId, token, dbId, sql, params = []) {
  const response = await fetch(`${API}/accounts/${accountId}/d1/database/${dbId}/query`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ sql, params }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body.success === false) {
    const reason = body?.errors?.map((item) => item.message).join('; ') || response.status;
    throw new Error(`Cloudflare refused the query: ${reason}`);
  }
  return body.result?.[0]?.results || [];
}

async function main() {
  const accountId = String(process.env.CLOUDFLARE_ACCOUNT_ID || '').trim();
  const token = String(process.env.CLOUDFLARE_API_TOKEN || '').trim();
  if (!accountId || !token) throw new Error('CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are required.');
  const dbId = databaseId();

  const broadcasts = await query(accountId, token, dbId,
    'SELECT id, title, type, audience_type, audience_value, scheduled_at, sent_at, created_at, created_by FROM notifications ORDER BY id DESC LIMIT 5');
  console.log(`Broadcasts: ${broadcasts.length} most recent.`);
  for (const row of broadcasts) {
    console.log(`  #${row.id} «${row.title}» type=${row.type} audience=${row.audience_type}${row.audience_value ? '/' + row.audience_value : ''} created=${row.created_at} sent=${row.sent_at || 'no'} scheduled=${row.scheduled_at || 'no'} by=${row.created_by || '?'}`);
  }

  const bell = await query(accountId, token, dbId,
    "SELECT user_type, count(*) AS rows FROM user_notifications WHERE created_at >= datetime('now','-2 hours') GROUP BY user_type");
  console.log(`Per-user bell rows written in the last two hours: ${bell.length ? bell.map((r) => `${r.user_type}=${r.rows}`).join(', ') : 'none'}.`);
  const recent = await query(accountId, token, dbId,
    'SELECT user_type, user_id, title, created_at FROM user_notifications ORDER BY id DESC LIMIT 5');
  for (const row of recent) console.log(`  bell ${row.user_type} #${row.user_id} «${row.title}» ${row.created_at}`);

  // What his student account would see in the student notifications list, and what the
  // admin's own bell holds. The bell sheet reads per-user rows; the notifications list
  // reads broadcasts. That difference is why a broadcast can be missing from a bell.
  const sid = Number(process.argv[2] || 20);
  const studentList = await query(accountId, token, dbId, `
    SELECT n.id, n.title, n.audience_type FROM notifications n
    WHERE (n.audience_type='all'
       OR (n.audience_type='student' AND n.audience_value=CAST(? AS TEXT))
       OR (n.audience_type='grade' AND EXISTS (SELECT 1 FROM students s WHERE s.id=? AND s.grade=n.audience_value)))
      AND (n.scheduled_at IS NULL OR datetime(n.scheduled_at)<=datetime('now'))
    ORDER BY n.id DESC LIMIT 10`, [sid, sid]);
  console.log(`Student #${sid} broadcast list: ${studentList.length ? studentList.map((r) => `#${r.id}(${r.audience_type}) «${r.title}»`).join(', ') : 'nothing'}.`);
  const bellRows = await query(accountId, token, dbId,
    "SELECT user_type, user_id, title, created_at FROM user_notifications WHERE user_type='admin' ORDER BY id DESC LIMIT 5");
  console.log(`Admin bell (per-user rows): ${bellRows.length ? bellRows.map((r) => `${r.user_type}#${r.user_id} «${r.title}»`).join(', ') : 'empty'}.`);

  // What the bell read itself returns for that student: per-user rows, plus the broadcasts
  // the bell now merges in (broadcasts minus that account's dismissals).
  const sidBell = await query(accountId, token, dbId,
    "SELECT id, title, read_at FROM user_notifications WHERE user_type='student' AND user_id=? ORDER BY id DESC LIMIT 20", [sid]);
  console.log(`Student #${sid} bell, per-user rows: ${sidBell.length ? sidBell.map((r) => `#${r.id} «${r.title}»`).join(', ') : 'EMPTY'}.`);
  let dismissals = 'table absent';
  try {
    const d = await query(accountId, token, dbId,
      "SELECT notification_id FROM notification_dismissals WHERE user_type='student' AND user_id=?", [sid]);
    dismissals = d.length ? d.map((r) => `#${r.notification_id}`).join(', ') : 'none';
  } catch (error) { dismissals = 'table absent'; }
  console.log(`Student #${sid} dismissed broadcasts: ${dismissals}.`);
  const mergedWhere = `(n.audience_type='all'
       OR (n.audience_type='student' AND n.audience_value=CAST(? AS TEXT))
       OR (n.audience_type='grade' AND EXISTS (SELECT 1 FROM students s WHERE s.id=? AND s.grade=n.audience_value)))
      AND (n.scheduled_at IS NULL OR datetime(n.scheduled_at)<=datetime('now'))`;
  let merged;
  try {
    merged = await query(accountId, token, dbId, `
      SELECT n.id, n.title FROM notifications n WHERE ${mergedWhere}
        AND NOT EXISTS (SELECT 1 FROM notification_dismissals d WHERE d.notification_id=n.id AND d.user_type='student' AND d.user_id=?)
      ORDER BY n.id DESC LIMIT 20`, [sid, sid, sid]);
  } catch (error) {
    // The dismissals table is created on the first bell read after the merge ships.
    merged = await query(accountId, token, dbId,
      `SELECT n.id, n.title FROM notifications n WHERE ${mergedWhere} ORDER BY n.id DESC LIMIT 20`, [sid, sid]);
    console.log('(no dismissals table yet: listing every broadcast the bell will merge in)');
  }
  console.log(`Student #${sid} bell after merge: ${merged.length ? merged.map((r) => `#${r.id} «${r.title}»`).join(', ') : 'nothing'}.`);

  let requests = 'table absent';
  try {
    const r = await query(accountId, token, dbId,
      'SELECT status, count(*) AS c FROM notification_delete_requests GROUP BY status');
    requests = r.length ? r.map((row) => `${row.status}=${row.c}`).join(', ') : 'none';
  } catch (error) { requests = 'table absent'; }
  console.log(`Delete requests: ${requests}.`);
  try {
    const rows = await query(accountId, token, dbId,
      'SELECT id,notification_id,notification_source,user_type,user_id,requester_name,notification_title,status,created_at,reviewed_at,reviewed_by FROM notification_delete_requests ORDER BY id DESC LIMIT 10');
    for (const row of rows) {
      console.log(`  request #${row.id} ${row.user_type}#${row.user_id} ${row.requester_name || ''} -> ${row.notification_source} #${row.notification_id} «${row.notification_title || ''}» status=${row.status} asked=${row.created_at} reviewed=${row.reviewed_at || 'no'} by=${row.reviewed_by || '-'}`);
    }
  } catch (error) { console.log(`  request rows unavailable: ${error.message}`); }

  let cron = 'table absent';
  try {
    const rows = await query(accountId, token, dbId,
      'SELECT ran_at,kind,due,result FROM cron_runs ORDER BY id DESC LIMIT 3');
    cron = rows.length ? rows.map((row) => `${row.ran_at} ${row.kind} due=${row.due} ${row.result || ''}`).join(' | ') : 'no runs recorded';
  } catch (error) { cron = 'table absent'; }
  console.log(`Cron runs: ${cron}.`);

  const counts = await query(accountId, token, dbId,
    "SELECT (SELECT count(*) FROM students WHERE COALESCE(is_active,1)=1) AS students, (SELECT count(*) FROM parents WHERE COALESCE(is_active,1)=1) AS parents, (SELECT count(*) FROM fcm_tokens) AS app_tokens");
  console.log(`Reachable: students ${counts[0]?.students ?? 0}, parents ${counts[0]?.parents ?? 0}, app push tokens ${counts[0]?.app_tokens ?? 0}.`);
}

main().catch((error) => { console.error(`::error::${error.message}`); process.exit(1); });
