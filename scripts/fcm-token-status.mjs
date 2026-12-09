#!/usr/bin/env node
// Read-only: how many app push tokens and browser subscriptions exist per role, and
// whether any token has ever had a successful FCM delivery. Prints counts only.
//
// usage: CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_API_TOKEN=... node scripts/fcm-token-status.mjs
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

  // Before the first phone registers, the table may not exist yet. That is zero
  // tokens, not a failure.
  let tokens = [];
  try {
    tokens = await query(accountId, token, dbId,
      'SELECT user_type, count(*) AS tokens, sum(CASE WHEN last_success_at IS NULL THEN 0 ELSE 1 END) AS ever_delivered FROM fcm_tokens GROUP BY user_type ORDER BY user_type');
  } catch (error) {
    if (!/no such table/i.test(error.message)) throw error;
    console.log('App push tokens: the fcm_tokens table does not exist yet, so none are registered.');
  }
  const subs = await query(accountId, token, dbId,
    'SELECT count(*) AS subscriptions FROM push_subscriptions');
  const objects = await query(accountId, token, dbId,
    "SELECT type, name FROM sqlite_master WHERE name IN ('fcm_tokens','idx_fcm_tokens_user') ORDER BY type DESC, name");
  console.log(`Schema: ${objects.map((row) => `${row.type} ${row.name}`).join(', ') || 'fcm_tokens and its index are missing'}.`);

  // Per-token detail: which role and account, when it registered, and what the app
  // reported about itself. The token itself is never printed, only its last 6 characters.
  let rows = [];
  try {
    rows = await query(accountId, token, dbId,
      'SELECT id, user_type, user_id, platform, substr(token,-6) AS tail, created_at, last_success_at, fail_count, length(coalesce(user_agent,\'\')) AS agent_len, coalesce(user_agent,\'\') AS agent FROM fcm_tokens ORDER BY created_at DESC LIMIT 20');
  } catch (error) {
    if (!/no such table/i.test(error.message)) throw error;
  }
  for (const row of rows) {
    console.log(`Token id=${row.id} ${row.user_type} #${row.user_id} platform=${row.platform} tail=…${row.tail} created=${row.created_at} last_success=${row.last_success_at || 'never'} fails=${row.fail_count} agent_len=${row.agent_len}`);
    console.log(`  agent: ${row.agent || '(none)'}`);
  }

  if (!tokens.length) console.log('App push tokens: none registered yet.');
  for (const row of tokens) console.log(`App push tokens: ${row.user_type} ${row.tokens} registered, ${row.ever_delivered} with a successful delivery.`);
  console.log(`Browser push subscriptions: ${subs[0]?.subscriptions ?? 0}.`);
}

main().catch((error) => {
  console.error(`::error::${error.message}`);
  process.exit(1);
});
