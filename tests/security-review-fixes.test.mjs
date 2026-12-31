// Three fixes from the security review, driven through the real worker: the public media
// route no longer hands out course files, the storage token is sealed at rest, and the
// PDF library is served from the academy's own host instead of a third-party CDN.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const source = fs.readFileSync(new URL('../worker.js', import.meta.url), 'utf8');
const worker = (await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`)).default;

function d1(db) {
  const norm = (a) => a.map((v) => (v === undefined ? null : typeof v === 'boolean' ? Number(v) : v));
  const prepare = (sql) => {
    const st = { sql, args: [], bind(...a) { st.args = norm(a); return st; },
      async first() { return db.prepare(sql).get(...st.args) ?? null; },
      async all() { return { results: db.prepare(sql).all(...st.args) }; },
      async run() { const r = db.prepare(sql).run(...st.args); return { meta: { last_row_id: Number(r.lastInsertRowid), changes: Number(r.changes) } }; } };
    return st;
  };
  return { prepare, batch: async (list) => { const out = []; for (const s of list) out.push(await s.run()); return out; }, exec: async (s) => db.exec(s) };
}
const hash = async (t) => Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t))).toString('base64url');

const IMAGE_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const VIDEO_BYTES = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 1, 2, 3, 4]);
const TOKEN = 'ghp_abcdefghijklmnopqrstuvwx1234';

let upstream = 'ok';
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const target = String(url);
  if (target.includes('api.github.com/user')) return new Response(JSON.stringify({ login: 'zm-storage' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  if (target.includes('api.github.com/repos/')) {
    if (upstream === 'missing') return new Response('{}', { status: 404 });
    const isVideo = /\.mp4$/i.test(target);
    return new Response(isVideo ? VIDEO_BYTES : IMAGE_BYTES, { status: 200, headers: { 'Content-Type': 'application/octet-stream' } });
  }
  return realFetch(url, init);
};
test.after(() => { globalThis.fetch = realFetch; });

const db = new DatabaseSync(':memory:');
db.exec(fs.readFileSync(new URL('../migrations/003_preview_legacy_core.sql', import.meta.url), 'utf8'));
db.exec('ALTER TABLE materials ADD COLUMN teacher_admin_id INTEGER');
db.exec(`CREATE TABLE ads (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT, body TEXT, image_url TEXT, link_url TEXT, cta_text TEXT, placement TEXT, priority INTEGER DEFAULT 0, starts_at TEXT, ends_at TEXT, is_active INTEGER DEFAULT 1, advertiser_name TEXT, payment_status TEXT DEFAULT 'paid')`);
db.exec(`CREATE TABLE academy_posts (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT, body TEXT, image_url TEXT, status TEXT DEFAULT 'published')`);

const env = { DB: d1(db), GITHUB_STORAGE_TOKEN: 'storage-token-used-as-the-seal-key', ALLOWED_ORIGINS: 'https://academy.example' };
const ctx = { waitUntil() {} };
const call = (path, headers = {}, method = 'GET', body) => worker.fetch(new Request('https://academy.example' + path, {
  method,
  headers: { Origin: 'https://academy.example', 'Content-Type': 'application/json', ...headers },
  body: body ? JSON.stringify(body) : undefined,
}), env, ctx);

// ---------- (5) the public media route ----------

test('an image from the storage repo still loads for anyone', async () => {
  const res = await call('/api/media/' + encodeURIComponent('media/logo.png'));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/png');
  assert.equal((await res.arrayBuffer()).byteLength, IMAGE_BYTES.byteLength);
});

test('a lesson video is refused to anyone without the signed playback path', async () => {
  const res = await call('/api/media/' + encodeURIComponent('media/lesson-1.mp4'));
  assert.equal(res.status, 403, 'a guessed or forwarded media address must not hand out a lesson');
  const body = new Uint8Array(await res.arrayBuffer());
  assert.ok(body.byteLength < 300 && String.fromCharCode(...body.slice(0, 4)) !== '\x00\x00\x00\x18', 'no video bytes leave with the refusal');
});

test('a note PDF is refused too, because notes go through the authenticated material route', async () => {
  const res = await call('/api/media/' + encodeURIComponent('media/notes.pdf'));
  assert.equal(res.status, 403);
});

test('an advertisement video keeps playing, because an ad is public by design', async () => {
  db.prepare('INSERT INTO ads(title,image_url,is_active) VALUES(?,?,1)').run('إعلان', 'https://zm-academy-api.example/api/media/' + encodeURIComponent('media/ad.mp4'));
  const res = await call('/api/media/' + encodeURIComponent('media/ad.mp4'));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'video/mp4');
});

test('a published post image path is honoured the same way', async () => {
  db.prepare('INSERT INTO academy_posts(title,body,image_url) VALUES(?,?,?)').run('خبر', 'نص', '/api/media/' + encodeURIComponent('media/post.mp4'));
  const res = await call('/api/media/' + encodeURIComponent('media/post.mp4'));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'video/mp4');
});

test('path tricks are still refused before anything is fetched', async () => {
  assert.equal((await call('/api/media/' + encodeURIComponent('media/../secret.mp4'))).status, 400);
  assert.equal((await call('/api/media/' + encodeURIComponent('other/thing.png'))).status, 400);
});

// ---------- (4) the storage token at rest ----------

let sessionSeq = 0;
async function adminToken() {
  db.exec(`INSERT OR IGNORE INTO admin_users(id,username,password_hash,role) VALUES(1,'adm','x','super_admin')`);
  sessionSeq += 1;
  const token = 'ADM' + sessionSeq;
  db.prepare(`INSERT INTO admin_sessions(admin_id,token_hash,expires_at) VALUES(1,?,datetime('now','+1 day'))`).run(await hash(token));
  return { Authorization: 'Bearer ' + token };
}

test('the storage token is stored sealed, and the panel still reports it', async () => {
  const headers = await adminToken();
  const posted = await call('/api/admin/platform/video/storage', headers, 'POST', { token: TOKEN, repo: 'ziadmohsen2410-zm/zm-academy-video' });
  assert.equal(posted.status, 200);
  const stored = db.prepare("SELECT value FROM video_secrets WHERE name='github_token'").get().value;
  assert.ok(stored.startsWith('enc:v1:'), 'the row must be sealed: ' + stored.slice(0, 12));
  assert.equal(stored.includes(TOKEN), false, 'the plain token must not survive in the database');
  const panel = await (await call('/api/admin/platform/video/storage', headers)).json();
  assert.equal(panel.configured, true);
  assert.equal(panel.token_tail, TOKEN.slice(-4), 'the panel reads it back, so the pipeline can too');
});

test('a row written before this change is sealed the first time it is read', async () => {
  const headers = await adminToken();
  db.prepare("INSERT INTO video_secrets(name,value,updated_at) VALUES('github_token',?,datetime('now')) ON CONFLICT(name) DO UPDATE SET value=excluded.value").run('ghp_legacyplaintextvalue0123456789');
  const panel = await (await call('/api/admin/platform/video/storage', headers)).json();
  assert.equal(panel.configured, true);
  assert.equal(panel.token_tail, '6789');
  const stored = db.prepare("SELECT value FROM video_secrets WHERE name='github_token'").get().value;
  assert.ok(stored.startsWith('enc:v1:'), 'reading it seals it');
});

// ---------- (3) the PDF library is ours ----------

test('the student viewer loads pdf.js from the academy, not from a third-party CDN', () => {
  const student = fs.readFileSync(new URL('../student.html', import.meta.url), 'utf8');
  assert.doesNotMatch(student, /cdnjs\.cloudflare\.com/, 'no script may come from a CDN any more');
  assert.doesNotMatch(student, /<script src="\.\/assets\/pdfjs\/pdf\.min\.js"><\/script>/, 'pdf library must not block portal first paint');
  assert.match(student, /s\.src="\.\/assets\/pdfjs\/pdf\.min\.js"/, 'pdf library loads lazily from the repo when a note opens');
  assert.match(student, /workerSrc="\.\/assets\/pdfjs\/pdf\.worker\.min\.js"/);
  for (const file of ['pdf.min.js', 'pdf.worker.min.js']) {
    const bytes = fs.statSync(new URL('../assets/pdfjs/' + file, import.meta.url)).size;
    assert.ok(bytes > 100000, file + ' must actually be in the repository, not a stub');
  }
  const lib = fs.readFileSync(new URL('../assets/pdfjs/pdf.min.js', import.meta.url), 'utf8');
  assert.match(lib, /3\.11\.174/, 'the vendored copy is the version the viewer was tested with');
});
