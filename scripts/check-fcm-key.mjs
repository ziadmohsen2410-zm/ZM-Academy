#!/usr/bin/env node
// Proves Google accepts the stored service account and that this project can send.
// It never sends to a real phone: the device token is a bogus string, so FCM answers
// with an unregistered/invalid error when the credentials are good, and with 401/403
// when they are not. Only status codes and error names are printed.
//
// usage: APP_SECRET_VALUE=... node scripts/check-fcm-key.mjs
import crypto from 'node:crypto';
import { decodeSecretJson } from './secret-json.mjs';

const SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const b64url = (value) => Buffer.from(value).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function main() {
  const account = decodeSecretJson(process.env.APP_SECRET_VALUE, 'FCM_SERVICE_ACCOUNT');
  const now = Math.floor(Date.now() / 1000);
  const tokenUri = account.token_uri || 'https://oauth2.googleapis.com/token';
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = b64url(JSON.stringify({ iss: account.client_email, scope: SCOPE, aud: tokenUri, iat: now, exp: now + 3600 }));
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${header}.${claim}`);
  const assertion = `${header}.${claim}.${b64url(signer.sign(account.private_key))}`;

  const tokenRes = await fetch(tokenUri, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
  });
  const tokenBody = await tokenRes.json().catch(() => ({}));
  if (!tokenRes.ok || !tokenBody.access_token) {
    console.error(`::error::Google refused the service account: HTTP ${tokenRes.status} ${tokenBody.error || ''} ${tokenBody.error_description || ''}`.trim());
    process.exit(1);
  }
  console.log(`Google issued an access token for ${account.client_email}.`);

  const sendRes = await fetch(`https://fcm.googleapis.com/v1/projects/${account.project_id}/messages:send`, {
    method: 'POST',
    headers: { authorization: `Bearer ${tokenBody.access_token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ message: { token: 'zm-probe-not-a-real-device-token', notification: { title: 'probe', body: 'probe' } } }),
  });
  const sendBody = await sendRes.json().catch(() => ({}));
  const status = sendBody?.error?.status || '';
  console.log(`FCM answered HTTP ${sendRes.status}${status ? ` ${status}` : ''}.`);
  if (sendRes.status === 401 || sendRes.status === 403) {
    console.error('::error::The key cannot send. Check that Firebase Cloud Messaging API is enabled for the project.');
    process.exit(1);
  }
  console.log('The key is valid for sending: FCM itself rejected the bogus device token, not the credentials.');
}

main().catch((error) => {
  console.error(`::error::${error.message}`);
  process.exit(1);
});
