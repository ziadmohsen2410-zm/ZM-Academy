// Answers one question about the token the Worker already holds for storage: what is it
// actually allowed to do? It prints only statuses, never the token.
const token = process.env.STORAGE_REPO_TOKEN || '';
if (!token) { console.log('NO_TOKEN'); process.exit(0); }
const H = { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json', 'User-Agent': 'zm-academy-probe' };
const REPO = 'ziadmohsen2410-zm/zm-academy-video';
async function call(path, opts = {}) {
  const r = await fetch('https://api.github.com' + path, { ...opts, headers: { ...H, ...(opts.headers || {}) } });
  const text = await r.text();
  let body = null;
  try { body = JSON.parse(text); } catch { body = text.slice(0, 200); }
  return { status: r.status, body, headers: r.headers };
}
const user = await call('/user');
console.log('TOKEN_PREFIX', token.slice(0, 4) + '…', 'len', token.length);
console.log('SCOPES', user.headers.get('x-oauth-scopes') || '(none: fine-grained token)');
console.log('LOGIN', user.body?.login || user.status);
const repos = await call('/user/repos?per_page=100&affiliation=owner');
console.log('VISIBLE_OWNER_REPOS', Array.isArray(repos.body) ? repos.body.length : repos.status);
if (Array.isArray(repos.body)) console.log('REPO_NAMES', repos.body.map((r) => r.name).join(','));
console.log('STORAGE_REPO', (await call('/repos/ziadmohsen2410-zm/ZM-Academy-Storage')).status);
const vid = await call('/repos/' + REPO);
console.log('VIDEO_REPO', vid.status, vid.body?.message || '');
if (vid.status === 404) {
  const create = await call('/user/repos', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'zm-academy-video', private: true, description: 'Private video sections for ZM Academy', auto_init: true }) });
  console.log('CREATE_REPO', create.status, create.body?.full_name || create.body?.message || '');
}
const rel = await call('/repos/' + REPO + '/releases', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tag_name: 'probe-' + Date.now(), name: 'probe', prerelease: true, body: 'token probe' }) });
console.log('CREATE_RELEASE', rel.status, rel.body?.id || rel.body?.message || '');
if (rel.status === 201) {
  const id = rel.body.id;
  const up = await fetch('https://uploads.github.com/repos/' + REPO + '/releases/' + id + '/assets?name=probe.txt', { method: 'POST', headers: { ...H, 'Content-Type': 'text/plain' }, body: 'hello from the probe' });
  const upBody = await up.json().catch(() => null);
  console.log('UPLOAD_ASSET', up.status, upBody?.id || upBody?.message || '');
  if (up.status === 201) {
    const dl = await fetch('https://api.github.com/repos/' + REPO + '/releases/assets/' + upBody.id, { headers: { ...H, Accept: 'application/octet-stream' }, redirect: 'manual' });
    const loc = dl.headers.get('location');
    console.log('ASSET_RESOLVE', dl.status, loc ? 'signed-url' : 'no-location');
    if (loc) { const bare = await fetch(loc); console.log('SIGNED_FETCH', bare.status, (await bare.text()).slice(0, 20)); }
  }
  console.log('CLEANUP_RELEASE', (await call('/repos/' + REPO + '/releases/' + id, { method: 'DELETE' })).status);
}
