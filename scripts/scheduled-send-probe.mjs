#!/usr/bin/env node
// Watches the scheduled-send cron without touching a real person: it inserts a broadcast
// addressed to a student id that does not exist, so the audience resolves to nobody and
// nothing is pushed, then reads whether the cron claimed it, then removes it.
//
// usage: CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_API_TOKEN=... node scripts/scheduled-send-probe.mjs insert|check|delete [id]
import { readFileSync } from 'node:fs';

const API = 'https://api.cloudflare.com/client/v4';
const TITLE = 'probe scheduled send';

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
  const mode = String(process.argv[2] || 'insert').trim();
  const id = Number(process.argv[3] || 0);

  if (mode === 'insert') {
    await query(accountId, token, dbId,
      "INSERT INTO notifications(title,body,type,audience_type,audience_value,scheduled_at,sent_at,created_by) VALUES(?,?,?,?,?,datetime('now','-1 minute'),NULL,'probe')",
      [TITLE, 'probe', 'general', 'student', '999999']);
    const rows = await query(accountId, token, dbId, 'SELECT id FROM notifications WHERE title=? ORDER BY id DESC LIMIT 1', [TITLE]);
    console.log(`probe inserted id=${rows[0]?.id ?? 0}`);
    return;
  }
  if (mode === 'check') {
    const rows = await query(accountId, token, dbId,
      'SELECT id,title,sent_at,scheduled_at,cancelled_at,sent_attempts FROM notifications WHERE id=?', [id]);
    console.log(`probe ${id}: ${JSON.stringify(rows[0] || null)}`);
    return;
  }
  if (mode === 'delete') {
    await query(accountId, token, dbId, 'DELETE FROM notifications WHERE id=? AND title=?', [id, TITLE]);
    console.log(`probe deleted id=${id}`);
    return;
  }
  if (mode === 'clear-cron') {
    // The cron heartbeat table only exists because of these probes; wipe its test rows.
    await query(accountId, token, dbId, 'DELETE FROM cron_runs');
    const left = await query(accountId, token, dbId, 'SELECT count(*) AS n FROM cron_runs');
    console.log(`cron_runs cleared, rows left=${Number(left[0]?.n || 0)}`);
    return;
  }
  throw new Error(`unknown mode ${mode}`);
}

main().catch((error) => { console.error(`::error::${error.message}`); process.exit(1); });
