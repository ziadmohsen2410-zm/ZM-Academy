// Real worker, real SQLite. A play inside the 2 minute grace window is free, a play after it
// costs a view, and the playback link lasts 30 minutes.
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
  return { prepare, batch: async (l) => { const o = []; for (const s of l) o.push(await s.run()); return o; } };
}
const hash = async (t) => Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t))).toString('base64url');
const db = new DatabaseSync(':memory:');
db.exec(fs.readFileSync(new URL('../migrations/003_preview_legacy_core.sql', import.meta.url), 'utf8'));
db.exec('ALTER TABLE materials ADD COLUMN teacher_admin_id INTEGER');
const env = { DB: d1(db), VIDEOS: {} };
const call = (method, path) => worker.fetch(new Request('https://academy.example' + path, { method, headers: { Authorization: 'Bearer STU' } }), env, { waitUntil() {} });
const start = async () => { const r = await call('POST', '/api/student/platform/video/sections/1/start'); return { status: r.status, ...(await r.json()) }; };

await call('GET', '/api/student/platform/video/materials/1'); // lazy shared tables
db.exec(`INSERT INTO students(id,name,phone) VALUES (5,'طالب','010')`);
try { db.exec(`UPDATE students SET approval_status='approved'`); } catch {}
db.prepare(`INSERT INTO student_sessions(student_id,token_hash,device_token_hash,expires_at) VALUES (5,?,?,datetime('now','+1 day'))`).run(await hash('STU'), 'dev5');
db.prepare(`INSERT INTO account_devices(account_type,account_id,device_token_hash,status) VALUES ('student',5,'dev5','approved')`).run();
db.exec(`INSERT INTO subjects(id,name,grade) VALUES (1,'s','g')`);
await call('GET', '/api/student/platform/video/materials/1'); // creates the video tables
db.exec(`INSERT INTO materials(id,subject_id,title,is_free) VALUES (1,1,'درس',1)`);
db.exec(`INSERT INTO video_sections(id,material_id,position,title,file_key,duration_seconds) VALUES (1,1,1,'جزء','k',60)`);
const ago = (min) => db.prepare(`UPDATE video_view_events SET started_at=datetime('now', ?)`).run(`-${min} minutes`);
const used = () => db.prepare('SELECT views_used u FROM video_entitlements WHERE student_id=5 AND section_id=1').get().u;

test('first play costs a view and the link lasts 30 minutes', async () => {
  const r = await start();
  assert.equal(r.status, 200, JSON.stringify(r));
  assert.equal(r.views_left, 2);
  assert.equal(r.grace, false);
  const e = Number(new URL(r.url).searchParams.get('e'));
  const ttl = e - Math.floor(Date.now() / 1000);
  assert.ok(ttl > 1790 && ttl <= 1800, 'ttl ' + ttl);
});
test('replays inside the grace window are free', async () => {
  for (let i = 0; i < 5; i++) { const r = await start(); assert.equal(r.grace, true); assert.equal(r.views_left, 2); }
  ago(1);
  const r = await start(); assert.equal(r.grace, true); assert.equal(used(), 1);
});
test('a replay after the grace window costs a view', async () => {
  ago(3);
  const r = await start();
  assert.equal(r.grace, false); assert.equal(r.views_left, 1); assert.equal(used(), 2);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM video_view_events').get().c, 2);
});
test('the old 25 minute behaviour is gone: 10 minutes later still costs', async () => {
  ago(10);
  const r = await start();
  assert.equal(r.grace, false); assert.equal(r.views_left, 0);
});
test('with no views left the next play after grace is refused', async () => {
  ago(3);
  const r = await start();
  assert.equal(r.status, 403); assert.equal(r.views_left, 0); assert.equal(used(), 3);
});
