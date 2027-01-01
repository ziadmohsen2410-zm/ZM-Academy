// Sponsor board end to end: the admin saves a sponsor ad with a student coupon,
// the public board payload carries the sponsor name and the coupon, and an ad
// whose payment is not confirmed never reaches the board.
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

const db = new DatabaseSync(':memory:');
db.exec(fs.readFileSync(new URL('../migrations/003_preview_legacy_core.sql', import.meta.url), 'utf8'));
const env = { DB: d1(db), ALLOWED_ORIGINS: 'https://academy.example' };
const ctx = { waitUntil() {} };
const call = (token, method, path, body) => worker.fetch(new Request('https://academy.example' + path, {
  method,
  headers: { Authorization: 'Bearer ' + token, Origin: 'https://academy.example', 'Content-Type': 'application/json' },
  body: body ? JSON.stringify(body) : undefined,
}), env, ctx);

await call('bogus', 'GET', '/api/student/platform/me');
db.prepare(`INSERT INTO admin_users(id,username,password_hash,role,display_name) VALUES (1,'root','x','super_admin','root')`).run();
db.prepare(`INSERT INTO admin_sessions(admin_id,token_hash,expires_at,device_token_hash) VALUES (1,?,datetime('now','+1 day'),'devA')`).run(await hash('A1'));

test('admin saves a sponsor ad with a coupon and the board payload carries both', async () => {
  const res = await call('A1', 'POST', '/api/admin/platform/ads', {
    title: 'خصم طلاب الأكاديمية', body: 'عرض خاص', advertiser_name: 'مكتبة النور',
    coupon_code: 'ZM10', placements: ['home', 'student'], size: 'md',
    price_egp: 500, payment_status: 'paid', is_active: true, priority: 5,
  });
  assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
  const board = await (await call('', 'GET', '/api/public/ads?placement=student')).json();
  assert.equal(board.ads.length, 1);
  assert.equal(board.ads[0].advertiser_name, 'مكتبة النور');
  assert.equal(board.ads[0].coupon_code, 'ZM10');
});

test('an ad without confirmed payment never reaches the board', async () => {
  await call('A1', 'POST', '/api/admin/platform/ads', {
    title: 'إعلان غير مدفوع', advertiser_name: 'محل تجريبي', coupon_code: 'NOPE',
    placements: ['student'], payment_status: 'pending', is_active: true,
  });
  const board = await (await call('', 'GET', '/api/public/ads?placement=student')).json();
  assert.equal(board.ads.length, 1);
  assert.equal(board.ads[0].coupon_code, 'ZM10');
});

test('editing the ad updates the coupon on the board', async () => {
  const list = await (await call('A1', 'GET', '/api/admin/platform/ads')).json();
  const ad = list.ads.find((a) => a.coupon_code === 'ZM10');
  assert.ok(ad, 'admin list carries the coupon for editing');
  const res = await call('A1', 'PUT', '/api/admin/platform/ads/' + ad.id, {
    title: ad.title, body: ad.body, advertiser_name: ad.advertiser_name,
    coupon_code: 'ZM15', placements: ['home', 'student'], size: 'md',
    price_egp: 500, payment_status: 'paid', is_active: true, priority: 5,
  });
  assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
  const board = await (await call('', 'GET', '/api/public/ads?placement=home')).json();
  assert.equal(board.ads[0].coupon_code, 'ZM15');
});

test('every board page shows the sponsor, copies the coupon, counts a view only when shown', () => {
  for (const page of ['index.html', 'login.html', 'register.html', 'student.html', 'teacher.html', 'parent.html']) {
    const html = fs.readFileSync(new URL('../' + page, import.meta.url), 'utf8');
    assert.ok(html.includes('برعاية: '), page + ' shows the sponsor name');
    assert.ok(html.includes('data-coupon'), page + ' carries a copyable coupon');
    assert.ok(html.includes('انسخ الكود'), page + ' has the copy button');
    assert.ok(html.includes('const seen=new Set()'), page + ' counts a view once per shown slide');
    assert.ok(!html.includes("ads.forEach(a=>{if(a&&Number.isFinite(Number(a.id)))fetch"), page + ' no longer counts hidden slides as views');
  }
  const admin = fs.readFileSync(new URL('../admin.html', import.meta.url), 'utf8');
  assert.ok(admin.includes('id="adCoupon"'), 'admin form has the coupon field');
  assert.ok(admin.includes("coupon_code:$('#adCoupon').value.trim()"), 'admin save sends the coupon');
  const home = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.ok(home.includes('id="zmSponsorName"'), 'homepage sponsor strip is driven by the real sponsor');
});

test('sponsor package prices are editable in admin and only saved prices reach the offer', async () => {
  const before = await (await call('', 'GET', '/api/public/ads?placement=home')).json();
  assert.deepEqual(before.sponsor_packages, { visibility: 0, ad: 0, coupon: 0 });
  const save = await call('A1', 'PUT', '/api/admin/platform/settings', {
    general: { sponsorPackages: { visibility: 350, ad: 650, coupon: 1100 } },
  });
  assert.equal(save.status, 200, JSON.stringify(await save.clone().json()));
  const after = await (await call('', 'GET', '/api/public/ads?placement=home')).json();
  assert.deepEqual(after.sponsor_packages, { visibility: 350, ad: 650, coupon: 1100 });
  const settings = await (await call('A1', 'GET', '/api/admin/platform/settings')).json();
  assert.deepEqual(settings.settings.general.sponsorPackages, { visibility: 350, ad: 650, coupon: 1100 });
  const admin = fs.readFileSync(new URL('../admin.html', import.meta.url), 'utf8');
  for (const id of ['sponsorPriceVisibility', 'sponsorPriceAd', 'sponsorPriceCoupon', 'saveSponsorPricesBtn', 'sponsorOfferPreview']) {
    assert.ok(admin.includes('id="' + id + '"'), 'admin has ' + id);
  }
  assert.ok(admin.includes('مقترح: 300') && admin.includes('مش معتمد'), 'proposed prices are labelled unapproved');
  const home = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.ok(home.includes('id="zmSponsorPackages"'), 'homepage offer shows saved package prices');
});
