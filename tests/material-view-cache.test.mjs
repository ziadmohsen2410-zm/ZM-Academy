// Drives the real worker's material view route against real SQLite: the file comes back
// cacheable, a second open revalidates to a 304 instead of resending it, and the access
// gate still answers 403 for a student who has not bought the material.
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

const PDF = new Uint8Array(4096);
PDF.set([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]); // %PDF-1.4
const UPSTREAM_ETAG = '"sha-of-the-stored-file"';

let upstreamCalls = 0;
let upstreamEtag = UPSTREAM_ETAG;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  if (String(url).includes('api.github.com')) {
    upstreamCalls += 1;
    if (init.headers && init.headers['If-None-Match'] === upstreamEtag) {
      return new Response(null, { status: 304, headers: { ETag: upstreamEtag } });
    }
    return new Response(PDF, { status: 200, headers: { ETag: upstreamEtag, 'Content-Type': 'application/pdf' } });
  }
  return realFetch(url, init);
};
test.after(() => { globalThis.fetch = realFetch; });

const db = new DatabaseSync(':memory:');
db.exec(fs.readFileSync(new URL('../migrations/003_preview_legacy_core.sql', import.meta.url), 'utf8'));
db.exec('ALTER TABLE materials ADD COLUMN teacher_admin_id INTEGER');

const env = { DB: d1(db), GITHUB_STORAGE_TOKEN: 'test-token', ALLOWED_ORIGINS: 'https://academy.example' };
const ctx = { waitUntil() {} };
const call = (token, path, headers = {}) => worker.fetch(new Request('https://academy.example' + path, {
  method: 'GET',
  headers: { Authorization: 'Bearer ' + token, Origin: 'https://academy.example', ...headers },
}), env, ctx);

await (async () => {
  db.exec(`INSERT INTO students(id,name,phone) VALUES (1,'طالب','01000000000'),(2,'طالب 2','01000000001')`);
  db.exec(`INSERT INTO subjects(id,name,grade) VALUES (1,'رياضيات','الصف الأول الثانوي')`);
  db.exec(`INSERT INTO student_subjects(student_id,subject_id) VALUES (1,1),(2,1)`);
  db.exec(`INSERT INTO materials(id,subject_id,title,type,price,is_free,file_key) VALUES
    (1,1,'مذكرة مجانية','pdf',0,1,'materials/free.pdf'),
    (2,1,'مذكرة مدفوعة','pdf',100,0,'materials/paid.pdf'),
    (3,1,'مذكرة تالتة','pdf',0,1,'materials/third.pdf')`);
  db.exec(`CREATE TABLE IF NOT EXISTS account_devices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_type TEXT NOT NULL CHECK(account_type IN ('student','teacher','parent')),
    account_id INTEGER NOT NULL,
    device_token_hash TEXT NOT NULL,
    device_name TEXT NOT NULL DEFAULT 'جهاز غير معروف',
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('approved','pending','suspended','rejected','revoked')),
    previous_device_id INTEGER,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    reviewed_at TEXT,
    reviewed_by INTEGER,
    UNIQUE(account_type, account_id, device_token_hash)
  )`);
  db.prepare(`INSERT INTO account_devices(account_type,account_id,device_token_hash,status) VALUES ('student',1,?,'approved'),('student',2,?,'approved')`)
    .run('dev1', 'dev2');
  db.prepare(`INSERT INTO student_sessions(student_id,token_hash,device_token_hash,expires_at) VALUES (1,?,?,datetime('now','+1 day'))`).run(await hash('S1'), 'dev1');
  db.prepare(`INSERT INTO student_sessions(student_id,token_hash,device_token_hash,expires_at) VALUES (2,?,?,datetime('now','+1 day'))`).run(await hash('S2'), 'dev2');
})();

test('the material is served cacheable: no no-store rides along beside the route header', async () => {
  const res = await call('S1', '/api/student/materials/1/view');
  assert.equal(res.status, 200);
  const cc = res.headers.get('cache-control') || '';
  assert.ok(!/no-store/.test(cc), 'no-store would make every open download the whole file again: ' + cc);
  assert.match(cc, /private, max-age=600, must-revalidate/);
  assert.equal(res.headers.get('etag'), UPSTREAM_ETAG);
  assert.match(res.headers.get('access-control-expose-headers') || '', /ETag/i, 'the page must be allowed to read the ETag');
  assert.equal(res.headers.get('content-type'), 'application/pdf');
  assert.equal((await res.arrayBuffer()).byteLength, PDF.byteLength);
  assert.equal(upstreamCalls, 1);
});

test('a second open asks "unchanged?" and gets a 304 with no body', async () => {
  const res = await call('S1', '/api/student/materials/1/view', { 'If-None-Match': UPSTREAM_ETAG });
  assert.equal(res.status, 304);
  assert.equal(res.headers.get('etag'), UPSTREAM_ETAG);
  assert.match(res.headers.get('access-control-expose-headers') || '', /ETag/i, 'the page must be allowed to read the ETag');
  assert.equal((await res.arrayBuffer()).byteLength, 0);
  assert.equal(upstreamCalls, 1, 'the worker answered from the copy it already holds');
});

test('a phone holding an older copy still gets the file', async () => {
  const res = await call('S1', '/api/student/materials/1/view', { 'If-None-Match': '"an-older-copy"' });
  assert.equal(res.status, 200);
  assert.equal((await res.arrayBuffer()).byteLength, PDF.byteLength);
});

test('an unchanged file upstream answers 304 to the phone without resending it', async () => {
  upstreamEtag = '"sha-of-the-stored-file-v2"';
  const res = await call('S1', '/api/student/materials/3/view', { 'If-None-Match': '"sha-of-the-stored-file-v2"' });
  assert.equal(res.status, 304, 'the upstream ETag matches, so the phone keeps its copy');
  upstreamEtag = UPSTREAM_ETAG;
});

test('the preflight lets a phone send If-None-Match', async () => {
  const res = await worker.fetch(new Request('https://academy.example/api/student/materials/1/view', {
    method: 'OPTIONS',
    headers: { Origin: 'https://academy.example', 'Access-Control-Request-Headers': 'authorization,if-none-match', 'Access-Control-Request-Method': 'GET' },
  }), env, ctx);
  assert.match(res.headers.get('access-control-allow-headers') || '', /If-None-Match/i);
});

test('the access gate still runs before any cached answer', async () => {
  const paid = await call('S1', '/api/student/materials/2/view');
  assert.equal(paid.status, 403, 'no approved purchase');
  const stranger = await call('S2', '/api/student/materials/2/view');
  assert.equal(stranger.status, 403);
  assert.equal((await call('nonsense', '/api/student/materials/1/view')).status, 401);
  assert.equal((await call('S1', '/api/student/materials/999/view')).status, 404);
});
