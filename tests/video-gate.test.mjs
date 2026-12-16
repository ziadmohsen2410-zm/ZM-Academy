// The playback link is the whole gate. If a signed link ever serves bytes without a valid
// signature, or keeps serving after the student's views are gone, the 3-views-per-section
// rule is decoration. This drives the real stream route with a fake database and a fake
// bucket and checks the refusals before the bytes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../worker.js', import.meta.url), 'utf8');
const worker = (await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`)).default;

const SECRET = 'test-secret';
const BODY = new Uint8Array(1000).map((_, i) => i % 256);

function fakeEnv({ material = { id: 5, is_free: 1, price: 0 }, order = null, parts = [], github = null, section = { id: 9, material_id: 5, file_key: 'videos/m5/s9.mp4', content_type: 'video/mp4' } } = {}) {
  const hits = [];
  const bucketCalls = [];
  const prepare = (sql) => {
    const statement = {
      sql,
      args: [],
      bind(...args) { statement.args = args; return statement; },
      async first() {
        hits.push(sql);
        if (/FROM video_secrets/.test(sql)) {
          // The worker reads secrets by name through a bound parameter, so the fake keys on
          // the argument rather than on the SQL text.
          const name = statement.args[0];
          if (name === 'playback') return { value: SECRET };
          if (name === 'github_token') return github ? { value: github.token } : null;
          if (name === 'github_repo') return github ? { value: github.repo } : null;
          return null;
        }
        if (/FROM video_section_parts/.test(sql)) return { results: parts, part_index: 1 };
        if (/FROM video_sections/.test(sql)) return section;
        if (/FROM materials/.test(sql)) return material;
        if (/FROM orders/.test(sql)) return order;
        return null;
      },
      async all() { hits.push(sql); return { results: /FROM video_section_parts/.test(sql) ? parts : [] }; },
      async run() { hits.push(sql); return { meta: { changes: 1 } }; },
    };
    return statement;
  };
  const env = {
    DB: { prepare, batch: async () => [] },
    VIDEOS: {
      async head(key) { bucketCalls.push(['head', key]); return { size: BODY.length }; },
      async get(key, opts) {
        bucketCalls.push(['get', key, opts]);
        const range = opts && opts.range;
        const slice = range ? BODY.slice(range.offset, range.offset + range.length) : BODY;
        return { body: slice, size: BODY.length };
      },
    },
  };
  return { env, hits, bucketCalls };
}

async function sign(studentId, sectionId, expiresAt) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`video:${studentId}:${sectionId}:${expiresAt}`));
  return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const call = (env, query, headers = {}) =>
  worker.fetch(new Request(`https://academy.example/api/video/9/stream${query}`, { headers }), env, { waitUntil() {} });

test('a forged signature never reaches the bucket', async () => {
  const { env, bucketCalls } = fakeEnv();
  const future = Math.floor(Date.now() / 1000) + 300;
  const res = await call(env, `?u=20&e=${future}&s=deadbeef`);
  assert.equal(res.status, 403);
  assert.equal(bucketCalls.length, 0);
});

test('a link without a signature is refused', async () => {
  const { env, bucketCalls } = fakeEnv();
  const res = await call(env, '?u=20');
  assert.equal(res.status, 403);
  assert.equal(bucketCalls.length, 0);
});

test('an expired link is refused even with the right signature', async () => {
  const { env, bucketCalls } = fakeEnv();
  const past = Math.floor(Date.now() / 1000) - 60;
  const res = await call(env, `?u=20&e=${past}&s=${await sign(20, 9, past)}`);
  assert.equal(res.status, 403);
  assert.equal(bucketCalls.length, 0);
});

test('a signed link for a student with no entitlement is refused', async () => {
  const { env, bucketCalls } = fakeEnv({ material: { id: 5, is_free: 0, price: 100 }, order: null });
  const future = Math.floor(Date.now() / 1000) + 300;
  const res = await call(env, `?u=20&e=${future}&s=${await sign(20, 9, future)}`);
  assert.equal(res.status, 403);
  assert.equal(bucketCalls.length, 0);
});

test('a valid link streams privately and honours a byte range', async () => {
  const { env, bucketCalls } = fakeEnv();
  const future = Math.floor(Date.now() / 1000) + 300;
  const signed = `?u=20&e=${future}&s=${await sign(20, 9, future)}`;
  const full = await call(env, signed);
  assert.equal(full.status, 200);
  assert.equal(full.headers.get('cache-control'), 'private, no-store');
  assert.equal(full.headers.get('content-disposition'), 'inline');
  assert.equal(full.headers.get('content-length'), String(BODY.length));

  const part = await call(env, signed, { range: 'bytes=100-199' });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-range'), 'bytes 100-199/1000');
  assert.equal(part.headers.get('content-length'), '100');
  assert.ok(bucketCalls.some((c) => c[0] === 'get' && c[2] && c[2].range));
});

test('with no bucket and no token the route says so instead of pretending', async () => {
  const { env } = fakeEnv();
  delete env.VIDEOS;
  delete env.GITHUB_STORAGE_TOKEN;
  const future = Math.floor(Date.now() / 1000) + 300;
  const res = await call(env, `?u=20&e=${future}&s=${await sign(20, 9, future)}`);
  assert.equal(res.status, 503);
});

test('the view counter is spent with a conditional update, not a read-then-write', () => {
  const claim = source.match(/UPDATE video_entitlements SET views_used=views_used\+1[\s\S]{0,200}?views_used < views_allowed/);
  assert.ok(claim, 'the atomic claim must keep the views_used < views_allowed guard');
  assert.ok(/const VIDEO_SECTION_MAX_SECONDS = 20 \* 60;/.test(source), 'a section is capped at 20 minutes');
  assert.ok(/const VIDEO_DEFAULT_VIEWS = 3;/.test(source), 'a section starts with 3 views');
});

test('a signed link streams a byte range out of the private repo, in pieces', async () => {
  const parts = [
    { part_index: 1, size_bytes: 600, asset_id: '101' },
    { part_index: 2, size_bytes: 400, asset_id: '102' },
  ];
  const { env } = fakeEnv({ parts, github: { token: 'tok', repo: 'owner/zm-academy-video' } });
  delete env.VIDEOS;
  const asked = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    const target = String(url);
    asked.push([target, opts.headers && (opts.headers.Range || opts.headers.range)]);
    if (/\/releases\/assets\/101$/.test(target)) {
      return new Response(null, { status: 302, headers: { location: 'https://signed.example/101' } });
    }
    if (/\/releases\/assets\/102$/.test(target)) {
      return new Response(null, { status: 302, headers: { location: 'https://signed.example/102' } });
    }
    if (target === 'https://signed.example/101') return new Response(new Uint8Array(101), { status: 206 });
    if (target === 'https://signed.example/102') return new Response(new Uint8Array(99), { status: 206 });
    throw new Error('unexpected fetch ' + target);
  };
  try {
    const future = Math.floor(Date.now() / 1000) + 300;
    const res = await call(env, `?u=20&e=${future}&s=${await sign(20, 9, future)}`, { range: 'bytes=500-699' });
    assert.equal(res.status, 206);
    assert.equal(res.headers.get('content-range'), 'bytes 500-699/1000');
    assert.equal(res.headers.get('content-length'), '200');
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    const body = new Uint8Array(await res.arrayBuffer());
    assert.equal(body.length, 200);
    const ranges = asked.filter((a) => /signed\.example/.test(a[0])).map((a) => a[1]);
    assert.deepEqual(ranges, ['bytes=500-599', 'bytes=0-99']);
    assert.ok(!asked.some((a) => /token|Bearer/.test(String(a[1] || ''))), 'the signed URLs are fetched without the token');
  } finally {
    globalThis.fetch = realFetch;
  }
});

// A route only exists if its path matches the block it was written into. The admin and
// student video routes were first written with the plain /api/admin and /api/student
// prefixes and every one of them answered "not found" in production. This keeps the
// prefix honest.
test('video routes live under the block prefix that actually dispatches them', () => {
  const admin = readFileSync(new URL('../admin.html', import.meta.url), 'utf8');
  const student = readFileSync(new URL('../student.html', import.meta.url), 'utf8');
  const flat = source.replace(/\\\//g, '/');
  for (const path of ['/api/admin/platform/video/storage', '/api/admin/platform/video/materials/', '/api/admin/platform/video/materials/unlock-requests']) {
    assert.ok(flat.includes(path), 'worker must route ' + path);
  }
  for (const path of ['/api/student/platform/video/materials/', '/api/student/platform/video/sections/']) {
    assert.ok(flat.includes(path), 'worker must route ' + path);
  }
  assert.ok(!flat.includes("'/api/admin/video/"), 'no admin video route outside the platform block');
  assert.ok(!flat.includes("'/api/student/video/"), 'no student video route outside the platform block');
  assert.ok(!admin.includes("'/api/admin/video/storage'"), 'the admin page must call the platform path');
  assert.ok(!admin.includes("'/api/admin/materials/unlock-requests'"), 'the admin page must call the platform path');
  assert.ok(admin.includes('/api/admin/platform/video/storage'), 'the admin page calls the storage route');
  assert.ok(student.includes('/api/student/platform/video/materials/'), 'the student page calls the sections route');
});

test('parent and teacher assistants are routed and the teacher one is teacher-only', () => {
  const flat = source.replace(/\\\//g, '/');
  assert.ok(flat.includes("path==='/api/parent/ai'"));
  assert.ok(flat.includes("path==='/api/admin/platform/teacher-ai'"));
  assert.ok(/teacher-ai'\) \{\s*if\(admin\.role!=='teacher'\)/.test(flat));
});

test('AI exam drafts are stored as draft and never published by the assistant', () => {
  const flat = source.replace(/\\\//g, '/');
  assert.ok(flat.includes("teacher-portal/exams/ai-draft"));
  assert.ok(/'draft',(?:null|blueprintDuration),1,0,1,admin\.username/.test(flat));
  assert.ok(/status='pending_review'[^`]*status='draft'/.test(flat));
});
