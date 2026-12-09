#!/usr/bin/env node
// Writes one row into the production app_secrets table from a GitHub secret.
//
// The value is sent as a bound query parameter, so it never appears in a command
// line, in a log line, or in the SQL text. The script prints only the row name and
// how many bytes landed.
//
// usage: APP_SECRET_NAME=fcm_service_account APP_SECRET_VALUE=... \
//        CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_API_TOKEN=... \
//        node scripts/write-app-secret.mjs
import { readFileSync } from 'node:fs';
import { decodeSecretJson } from './secret-json.mjs';

const API = 'https://api.cloudflare.com/client/v4';

export function normalizeServiceAccount(raw) {
  const parsed = decodeSecretJson(raw, 'FCM_SERVICE_ACCOUNT');
  const missing = ['type', 'project_id', 'private_key', 'client_email'].filter((key) => !parsed[key]);
  if (missing.length) {
    throw new Error(`FCM_SERVICE_ACCOUNT is missing ${missing.join(', ')}; it does not look like a service-account key.`);
  }
  if (parsed.type !== 'service_account') {
    throw new Error(`FCM_SERVICE_ACCOUNT has type "${parsed.type}", expected service_account.`);
  }
  if (!String(parsed.private_key).includes('PRIVATE KEY')) {
    throw new Error('FCM_SERVICE_ACCOUNT private_key is not a PEM private key; the paste was probably truncated.');
  }
  return { json: JSON.stringify(parsed), projectId: String(parsed.project_id) };
}

function databaseId() {
  const toml = readFileSync('wrangler.toml', 'utf8');
  const match = toml.match(/^database_id\s*=\s*"([^"]+)"/m);
  if (!match) throw new Error('wrangler.toml has no database_id.');
  return match[1];
}

async function query(accountId, token, dbId, sql, params) {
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
  const name = String(process.env.APP_SECRET_NAME || '').trim();
  if (!/^[a-z0-9_]{3,60}$/.test(name)) throw new Error('APP_SECRET_NAME must be a lowercase name like fcm_service_account.');
  const accountId = String(process.env.CLOUDFLARE_ACCOUNT_ID || '').trim();
  const token = String(process.env.CLOUDFLARE_API_TOKEN || '').trim();
  if (!accountId || !token) throw new Error('CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are required.');

  const { json, projectId } = normalizeServiceAccount(process.env.APP_SECRET_VALUE);
  console.log(`Secret ${name} looks valid (project ${projectId}). Writing to production D1.`);

  const dbId = databaseId();
  await query(
    accountId,
    token,
    dbId,
    "INSERT INTO app_secrets(name,value,created_at) VALUES(?,?,datetime('now')) ON CONFLICT(name) DO UPDATE SET value=excluded.value",
    [name, json],
  );

  const rows = await query(accountId, token, dbId, 'SELECT name, length(value) AS bytes FROM app_secrets WHERE name=?', [name]);
  const row = rows[0];
  if (!row) throw new Error(`Row ${name} is not in app_secrets after the write.`);
  console.log(`Written: ${row.name} (${row.bytes} bytes stored).`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error(`::error::${error.message}`);
    process.exit(1);
  });
}
