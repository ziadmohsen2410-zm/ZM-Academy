// The paid ad card is sized per ad: every ad carries its own sm|md|lg, the card gets the
// preset itself (not the page), and «متوسط» must stay exactly the card we ship today.
// The admin form must accept several places per ad, and the older single-placement rows
// and the old site-wide default must keep working.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const script = existsSync('assets/zm-ad-size.js') ? readFileSync('assets/zm-ad-size.js', 'utf8') : '';
const worker = readFileSync('worker.js', 'utf8');
const admin = readFileSync('admin.html', 'utf8');

test('the shared script sizes each ad card, never the whole page', () => {
  assert.ok(script.includes("data-ad-size"), 'the size must come from the ad itself');
  assert.ok(script.includes("card.classList.add(want)"), 'the class belongs on the card');
  assert.ok(!/body\.zm-ad-size-/.test(script), 'no site-wide size class may come back');
  assert.ok(script.includes('.zm-paid-ad.zm-ad-size-sm'), 'the presets must be scoped to the ad card');
  assert.ok(script.includes('MutationObserver'), 'ads render after the script, so it must watch the list');
  assert.ok(script.includes('#zm-paid-ads-list{align-items:start'), 'a card keeps its own height instead of stretching to the tallest slide');
  assert.ok(script.includes('function fit(list)'), 'the slot must follow the card on show, so a small ad leaves no empty space');
});

test('every page that renders an ad loads the shared script and stamps the ad size', () => {
  for (const page of ['index.html', 'login.html', 'parent.html', 'register.html', 'student.html', 'teacher.html']) {
    const html = readFileSync(page, 'utf8');
    assert.ok(html.includes('zm-paid-ads-slot'), `${page} has no ad slot`);
    assert.ok(html.includes('assets/zm-ad-size.js'), `${page} does not load the ad-size script`);
    assert.ok(html.includes("' data-ad-size=\"'+v+'\"'"), `${page} does not pass the ad size to the card`);
  }
});

test('the admin form takes several places and a size for each ad', () => {
  assert.ok(admin.includes('id="adPlacements"'), 'the single placement select must become a checkbox group');
  assert.ok(!admin.includes('id="adPlacement"'), 'the old single select must be gone');
  for (const place of ['home', 'login', 'register', 'student', 'parent', 'teacher', 'all']) {
    assert.ok(admin.includes(`<input type="checkbox" value="${place}">`), `no checkbox for ${place}`);
  }
  assert.ok(admin.includes('id="adSize"'), 'the ad form needs its own size control');
  assert.ok(admin.includes("placements:[...document.querySelectorAll('#adPlacements input:checked')].map(cb=>cb.value)"), 'saving an ad must send every checked place');
  assert.ok(admin.includes("size:$('#adSize').value"), 'saving an ad must send its size');
});

test('the ads table shows the places and the size of each ad', () => {
  assert.ok(admin.includes('<th>الأماكن</th><th>الحجم</th>'), 'the table needs the two new columns');
  assert.ok(admin.includes('adPlacesText(ad)') && admin.includes('AD_SIZE_LABEL[adSizeOf(ad)]'));
  assert.ok(admin.includes('const adPlacesOf = (ad) =>'), 'legacy single-placement rows must still render');
});

test('the old site-wide card became the default size for new ads', () => {
  assert.ok(admin.includes('الحجم الافتراضي للإعلانات الجديدة'));
  assert.ok(admin.includes('window.__adDefaultSize'), 'the form default comes from the saved setting');
  assert.ok(admin.includes("adSize:(window.__adDefaultSize||'md')"), 'saving platform settings must keep the default size');
  assert.ok(!admin.includes('adSizes'), 'no per-place setting is left over');
});

test('the public ads endpoint answers for every place an ad is saved in', () => {
  const start = worker.indexOf("path === '/api/public/ads'");
  const body = worker.slice(start, start + 2600);
  assert.ok(body.includes('json_each'), 'the placements list must be searched');
  assert.ok(body.includes("placement='all'"), 'the legacy single placement must keep working');
  assert.ok(body.includes("await ensureColumn(env,'ads','placements','TEXT')"));
  assert.ok(body.includes("await ensureColumn(env,'ads','size','TEXT')"), 'the size column stays empty on ads saved before sizes existed');
  assert.ok(body.includes("CASE WHEN lower(size) IN ('sm','md','lg')"), 'an ad without its own size falls back to the default');
  assert.ok(body.includes("general.adSize"), 'the default comes from the platform setting');
});

test('saving an ad stores the places list and the size, and keeps the old column in step', () => {
  assert.ok(worker.includes('const adPlacementsFrom = (b) =>'));
  assert.ok(worker.includes('const adSizeFrom = (b) =>'));
  assert.equal((worker.match(/JSON\.stringify\(placements\)/g) || []).length, 2, 'create and update both store the list');
  assert.ok(worker.includes("const legacyPlacement = placements.includes('all') ? 'all' : placements[0];"));
  assert.equal((worker.match(/adSizeFrom\(b\)/g) || []).length, 2, 'create and update both store the size');
});

// Behaviour: run the real script over a rendered slot.
function render(cards) {
  const dom = new JSDOM(
    '<!doctype html><html><head></head><body><div class="zm-paid-ads"><div id="zm-paid-ads-list" class="zm-paid-ads-list">' +
      cards.map((c) => `<a class="zm-paid-ad${c.on ? ' on' : ''}"${c.size ? ` data-ad-size="${c.size}"` : ''}></a>`).join('') +
      '</div></div></body></html>',
    { runScripts: 'outside-only' }
  );
  dom.window.eval(script);
  return dom.window;
}

test('each ad takes its own size, and a medium ad is left untouched', () => {
  const win = render([{ size: 'sm', on: true }, { size: 'lg' }, { size: 'md', on: true }, { on: true }]);
  const cards = win.document.querySelectorAll('.zm-paid-ad');
  assert.equal(cards[0].className, 'zm-paid-ad on zm-ad-size-sm');
  assert.equal(cards[1].className, 'zm-paid-ad zm-ad-size-lg');
  assert.equal(cards[2].className, 'zm-paid-ad on', 'medium must apply nothing at all');
  assert.equal(cards[3].className, 'zm-paid-ad on', 'an ad with no size must stay as it is');
  assert.ok(win.document.getElementById('zm-ad-size-css'), 'the presets are added once');
});

test('a small and a big ad can sit in the same slot', () => {
  const win = render([{ size: 'sm' }, { size: 'lg' }]);
  const cards = win.document.querySelectorAll('.zm-paid-ad');
  assert.ok(cards[0].classList.contains('zm-ad-size-sm'));
  assert.ok(cards[1].classList.contains('zm-ad-size-lg'));
});

test('an ad rendered after the script still gets its size', async () => {
  const win = render([]);
  const list = win.document.getElementById('zm-paid-ads-list');
  const card = win.document.createElement('div');
  card.className = 'zm-paid-ad';
  card.setAttribute('data-ad-size', 'lg');
  list.appendChild(card);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(card.classList.contains('zm-ad-size-lg'));
});

test('the ads table reports the size an ad really renders at', () => {
  const start = worker.indexOf("if (path==='/api/admin/platform/ads')");
  assert.ok(start > 0);
  const body = worker.slice(start, start + 2200);
  assert.ok(body.includes('const fallbackSize'), 'the panel needs the platform default');
  assert.ok(body.includes("['sm','md','lg'].includes(own) ? own : fallbackSize"), 'an ad without its own size shows the default it renders at');
});
