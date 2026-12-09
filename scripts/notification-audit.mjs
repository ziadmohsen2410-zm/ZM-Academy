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

  const counts = await query(accountId, token, dbId,
    "SELECT (SELECT count(*) FROM students WHERE COALESCE(is_active,1)=1) AS students, (SELECT count(*) FROM parents WHERE COALESCE(is_active,1)=1) AS parents, (SELECT count(*) FROM fcm_tokens) AS app_tokens");
  console.log(`Reachable: students ${counts[0]?.students ?? 0}, parents ${counts[0]?.parents ?? 0}, app push tokens ${counts[0]?.app_tokens ?? 0}.`);
}

main().catch((error) => { console.error(`::error::${error.message}`); process.exit(1); });
