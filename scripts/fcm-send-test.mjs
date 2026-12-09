#!/usr/bin/env node
// Sends one real push to the newest registered phone for a role, so delivery can be
// proven end to end without signing in as an admin. The payload mirrors the Worker's
// own send, and a successful answer marks the token's last delivery the same way the
// Worker does. Only the token's last six characters are ever printed.
//
// usage: CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_API_TOKEN=... node scripts/fcm-send-test.mjs [admin|student|parent]
import { readFileSync } from 'node:fs';
import crypto from 'node:crypto';

const API = 'https://api.cloudflare.com/client/v4';
const SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const ROLES = ['admin', 'student', 'parent'];
const b64url = (value) => Buffer.from(value).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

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

async function accessTokenFor(account) {
  const now = Math.floor(Date.now() / 1000);
  const tokenUri = account.token_uri || 'https://oauth2.googleapis.com/token';
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = b64url(JSON.stringify({ iss: account.client_email, scope: SCOPE, aud: tokenUri, iat: now, exp: now + 3600 }));
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${header}.${claim}`);
  const assertion = `${header}.${claim}.${b64url(signer.sign(account.private_key))}`;
  const response = await fetch(tokenUri, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.access_token) throw new Error(`Google refused the service account: HTTP ${response.status} ${body.error || ''}`.trim());
  return body.access_token;
}

async function main() {
  const role = String(process.argv[2] || 'admin').trim();
  if (!ROLES.includes(role)) throw new Error(`role must be one of ${ROLES.join(', ')}.`);
  const accountId = String(process.env.CLOUDFLARE_ACCOUNT_ID || '').trim();
  const apiToken = String(process.env.CLOUDFLARE_API_TOKEN || '').trim();
  if (!accountId || !apiToken) throw new Error('CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are required.');
  const dbId = databaseId();

  const secret = await query(accountId, apiToken, dbId, "SELECT value FROM app_secrets WHERE name='fcm_service_account'");
  if (!secret.length) throw new Error('app_secrets has no fcm_service_account row.');
  const account = JSON.parse(secret[0].value);

  const rows = await query(accountId, apiToken, dbId,
    'SELECT id, user_id, token, substr(token,-6) AS tail FROM fcm_tokens WHERE user_type=? ORDER BY created_at DESC LIMIT 1', [role]);
  if (!rows.length) throw new Error(`no ${role} phone has registered a token yet.`);
  const row = rows[0];

  const accessToken = await accessTokenFor(account);
  const projectId = account.project_id;
  const response = await fetch(`https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`, {
    method: 'POST',
    headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ message: {
      token: row.token,
      notification: { title: 'تجربة إشعارات ZM Academy', body: 'لو الإشعار ده وصل، الإشعارات شغالة على الموبايل.' },
      data: { type: 'test', link: '', tag: '' },
      android: { priority: 'HIGH', notification: { channel_id: 'zm_academy' } },
    } }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    console.error(`::error::FCM refused the push: HTTP ${response.status} ${body?.error?.status || ''} ${String(body?.error?.message || '').slice(0, 200)}`.trim());
    process.exit(1);
  }
  console.log(`FCM accepted the push for ${role} #${row.user_id} (token …${row.tail}): ${body.name || 'accepted'}.`);
  await query(accountId, apiToken, dbId, "UPDATE fcm_tokens SET last_success_at=datetime('now'), fail_count=0 WHERE id=?", [row.id]);
  console.log('Marked that token as delivered.');
}

main().catch((error) => { console.error(`::error::${error.message}`); process.exit(1); });
