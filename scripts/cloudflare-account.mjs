#!/usr/bin/env node
// Read-only: does this account have R2 (and Stream) available, and what is already in it.
// Answers "where can video live" without touching anything.
const API = 'https://api.cloudflare.com/client/v4';

async function get(path, token) {
  const response = await fetch(`${API}${path}`, { headers: { authorization: `Bearer ${token}` } });
  const body = await response.json().catch(() => ({}));
  return { status: response.status, ok: response.ok && body.success !== false, body };
}

async function main() {
  const accountId = String(process.env.CLOUDFLARE_ACCOUNT_ID || '').trim();
  const token = String(process.env.CLOUDFLARE_API_TOKEN || '').trim();
  if (!accountId || !token) throw new Error('CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are required.');

  const buckets = await get(`/accounts/${accountId}/r2/buckets`, token);
  if (buckets.ok) {
    const list = buckets.body?.result?.buckets || buckets.body?.result || [];
    console.log(`R2 reachable. Buckets: ${Array.isArray(list) && list.length ? list.map((b) => b.name).join(', ') : 'none'}`);
  } else {
    const reason = buckets.body?.errors?.map((e) => e.message).join('; ') || buckets.status;
    console.log(`R2 not readable with this token: ${reason}`);
  }

  const stream = await get(`/accounts/${accountId}/stream?limit=1`, token);
  if (stream.ok) {
    const videos = stream.body?.result || [];
    console.log(`Stream reachable. Videos in the account: ${Array.isArray(videos) ? videos.length : 'unknown'}`);
  } else {
    const reason = stream.body?.errors?.map((e) => e.message).join('; ') || stream.status;
    console.log(`Stream not readable with this token: ${reason}`);
  }
}

main().catch((error) => { console.error(`::error::${error.message}`); process.exit(1); });
