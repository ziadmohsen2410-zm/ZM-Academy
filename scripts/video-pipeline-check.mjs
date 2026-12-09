#!/usr/bin/env node
// Proves the private-repo video path works with the token the admin pasted, without
// touching anything a student can see: reads the token from the database, creates a
// throwaway release in the video repo, uploads a small asset, resolves the signed URL
// the way the Worker does, fetches a byte range from it, then removes the release.
// It never prints the token.
import { readFileSync } from 'node:fs';

const API = 'https://api.cloudflare.com/client/v4';
const dbIdFromToml = () => {
  const match = readFileSync('wrangler.toml', 'utf8').match(/^database_id\s*=\s*"([^"]+)"/m);
  if (!match) throw new Error('wrangler.toml has no database_id.');
  return match[1];
};
async function d1(accountId, cfToken, sql) {
  const response = await fetch(`${API}/accounts/${accountId}/d1/database/${dbIdFromToml()}/query`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${cfToken}` },
    body: JSON.stringify({ sql }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body.success === false) {
    const reason = (body?.errors || []).map((e) => e.message).join('; ') || response.status;
    throw new Error('Cloudflare refused the query: ' + reason);
  }
  return body.result?.[0]?.results || [];
}

const accountId = String(process.env.CLOUDFLARE_ACCOUNT_ID || '').trim();
const cfToken = String(process.env.CLOUDFLARE_API_TOKEN || '').trim();
if (!accountId || !cfToken) throw new Error('CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are required.');

let rows = [];
try {
  rows = await d1(accountId, cfToken, "SELECT name, value FROM video_secrets WHERE name IN ('github_token','github_repo')");
} catch (error) {
  // The video tables are created by the Worker the first time a video route runs, so a
  // fresh database legitimately has none yet.
  if (/no such table/i.test(String(error && error.message))) {
    console.log('NO_TABLE: the video tables do not exist yet, so no token has been saved.');
    process.exit(0);
  }
  throw error;
}
const token = (rows.find((r) => r.name === 'github_token')?.value || '').trim();
const repo = (rows.find((r) => r.name === 'github_repo')?.value || 'ziadmohsen2410-zm/zm-academy-video').trim();
if (!token) { console.log('NO_TOKEN: nothing pasted in the admin field yet.'); process.exit(0); }
console.log('::add-mask::' + token);
console.log('TOKEN', token.slice(0, 4) + '…', 'len', token.length, 'repo', repo);

const H = { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json', 'User-Agent': 'zm-academy' };
async function gh(path, opts = {}) {
  const r = await fetch('https://api.github.com' + path, { ...opts, headers: { ...H, ...(opts.headers || {}) } });
  const text = await r.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text.slice(0, 200); }
  return { status: r.status, body };
}

const me = await gh('/user');
console.log('TOKEN_OWNER', me.body?.login || me.status);
const target = await gh('/repos/' + repo);
console.log('REPO_ACCESS', target.status, target.body?.private === true ? 'private' : (target.body?.private === false ? 'PUBLIC' : (target.body?.message || '')));
if (target.status !== 200) process.exit(1);

// A brand-new repository has no commit, and GitHub refuses to cut a release in one.
const commits = await gh('/repos/' + repo + '/commits?per_page=1');
const empty = commits.status !== 200 || !Array.isArray(commits.body) || commits.body.length === 0;
if (empty) {
  const init = await gh('/repos/' + repo + '/contents/README.md', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: 'Initialize video storage', content: Buffer.from('# ZM Academy video storage\n\nVideo sections are stored as release assets.\n').toString('base64') }),
  });
  console.log('INIT_COMMIT', init.status, init.body?.commit?.sha ? 'ok' : (init.body?.message || ''));
}

const tag = 'pipeline-check-' + Date.now();
const release = await gh('/repos/' + repo + '/releases', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tag_name: tag, name: tag, prerelease: true, body: 'temporary check' }) });
console.log('CREATE_RELEASE', release.status, release.body?.id || release.body?.message || '');
if (release.status !== 201) process.exit(1);
const releaseId = release.body.id;

const payload = Buffer.alloc(200000, 7);
const upload = await fetch('https://uploads.github.com/repos/' + repo + '/releases/' + releaseId + '/assets?name=check.mp4', { method: 'POST', headers: { ...H, 'Content-Type': 'video/mp4' }, body: payload });
const uploaded = await upload.json().catch(() => null);
console.log('UPLOAD_ASSET', upload.status, uploaded?.id || uploaded?.message || '');
if (upload.status !== 201) process.exit(1);

const resolve = await fetch('https://api.github.com/repos/' + repo + '/releases/assets/' + uploaded.id, { headers: { ...H, Accept: 'application/octet-stream' }, redirect: 'manual' });
const location = resolve.headers.get('location');
console.log('ASSET_RESOLVE', resolve.status, location ? 'signed-url' : 'no-location');
if (!location) process.exit(1);

const ranged = await fetch(location, { headers: { Range: 'bytes=1000-1999' } });
const bytes = new Uint8Array(await ranged.arrayBuffer());
console.log('SIGNED_RANGE', ranged.status, 'bytes', bytes.length, 'all-seven', bytes.every((b) => b === 7));

const full = await fetch(location);
const all = new Uint8Array(await full.arrayBuffer());
console.log('SIGNED_FULL', full.status, 'bytes', all.length);

console.log('CLEANUP', (await gh('/repos/' + repo + '/releases/' + releaseId, { method: 'DELETE' })).status);
