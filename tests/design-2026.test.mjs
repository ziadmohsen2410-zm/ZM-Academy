import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8');

test('2026 design layer is loaded on the main pages', () => {
  for (const page of ['index.html', 'student.html', 'teacher.html', 'parent.html', 'admin.html', 'login.html', 'register.html', 'apps.html']) {
    const html = read(page);
    assert.ok(html.includes('assets/zm-design-2026.css'), page + ' missing design css');
    assert.ok(html.includes('assets/zm-design-2026.js'), page + ' missing design js');
    assert.ok(html.includes('brand-logo'), page + ' missing original academy logo');
  }
});

test('homepage keeps every portal entry clear', () => {
  const home = read('index.html');
  for (const href of ['./teacher.html', './parent.html', './login.html', './register.html', ]) {
    assert.ok(home.includes(href), 'homepage missing ' + href);
  }
  assert.ok(home.includes('طالب جديد · إنشاء حساب'));
  assert.ok(!home.includes('assistant.html'), 'assistant must not appear outside');
  assert.ok(!read('assets/zm-design-2026.js').includes('./assistant.html'), 'design layer must not link the assistant outside');
  assert.ok(!home.includes('المادة الأولى أساس الأكاديمية'));
  assert.ok(!home.includes('المادة الأولى · أساس الأكاديمية'));
});

test('assistant is a full chat page reusing the student session', () => {
  assert.ok(existsSync(new URL('../assistant.html', import.meta.url)));
  const ai = read('assistant.html');
  assert.ok(ai.includes('/api/student/platform/ai'));
  assert.ok(ai.includes('zm_student_token'));
  assert.ok(ai.includes('محادثة جديدة'));
  assert.ok(ai.includes("location.replace('./login.html')"), 'assistant page redirects to student login when signed out');
});

test('design layer carries dark/light and mobile bottom nav', () => {
  const css = read('assets/zm-design-2026.css');
  assert.ok(css.includes('#050a1e'));
  assert.ok(css.includes('#e8b93e'));
  assert.ok(css.includes('data-zm-mode="light"'));
  assert.ok(css.includes('.zm-bottom-nav'));
  assert.ok(css.includes('overflow-x:clip'));
});

test('homepage body matches the approved mockup structure', () => {
  const home = read('index.html');
  for (const marker of ['zm-marquee', 'zm-sponsor-strip', 'zm-subjects',
    'id="basics"', 'zm-basics', 'id="thinking-lab"', 'id="roadmap"', 'zm-hero-search',
    'إعلانات المدرسين', 'الراعي الرسمي للأكاديمية']) {
    assert.ok(home.includes(marker), 'homepage body missing ' + marker);
  }
  const phil = home.indexOf('الفلسفة والمنطق');
  const psych = home.indexOf('علم النفس والاجتماع');
  assert.ok(phil > -1 && psych > phil, 'philosophy/logic must come before psychology/sociology');
  assert.ok(!home.includes('المادة الأولى'), 'no first-subject label');
});

test('design css carries the mockup body metrics and accent colours', () => {
  const css = read('assets/zm-design-2026.css');
  for (const marker of ['#2dd4bf', '#a78bfa', '#fb7185', 'padding-block:110px',
    'repeat(4,minmax(0,1fr))', '.zm-subject-head', '.zm-basics', '.zm-lab', '.zm-road', '.zm-game']) {
    assert.ok(css.includes(marker), 'css missing ' + marker);
  }
});

test('parity pass: fresh asset version, hero order, ads below sponsor', () => {
  const home = read('index.html');
  assert.ok(home.includes('zm-design-2026.css?v=20261231g'));
  assert.ok(!home.includes('zm-design-2026.css?v=2"'));
  assert.ok(home.indexOf('<header>') < home.indexOf('zm-paid-ads-slot'), 'paid ads must not precede header');
  assert.ok(home.indexOf('zm-sponsor-strip') < home.indexOf('zm-paid-ads-slot'), 'paid ads below sponsor strip');
  const hero = home.slice(home.indexOf('<section class="hero"'));
  assert.ok(hero.indexOf('hero-copy') < hero.indexOf('home-teachers'), 'hero title before teacher card');
  assert.ok(hero.indexOf('zmHeroSearch') < hero.indexOf('hero-actions'), 'search before portal actions');
  assert.ok(read('sw.js').includes('zm-academy-v55'));
});

test('download page is a designed student download page without admin app', () => {
  const apps = read('apps.html');
  assert.ok(apps.includes('zm-apps-hero'));
  assert.ok(apps.includes('./downloads/zm-academy-student.apk'));
  assert.ok(apps.includes('ZM AI'));
  assert.ok(!apps.includes('zm-academy-admin.apk'));
  assert.ok(!apps.includes('class="note"'), 'download page has no bottom note section');
  assert.ok(!apps.includes('class="foot"'), 'download page has no bottom links section');
  const js = read('assets/zm-design-2026.js') + read('assets/zm-curriculum-bg.js');
  assert.ok(!js.includes("nav.className = 'zm-bottom-nav'"), 'no bottom bar injected on public/download pages');
  assert.ok(!js.includes('zm-portal-bar'), 'no repeated portal column under the hero');
  assert.ok(read('student.html').includes('zm-bottom-nav'), 'student dashboard keeps its internal bottom bar');
  assert.ok(read('parent.html').includes('zm-bottom-nav'), 'parent dashboard keeps its internal bottom bar');
});

test('light mode text stays readable over the dark parity layer', () => {
  const css = read('assets/zm-design-2026.css');
  const light = css.slice(css.indexOf('/* light mode readability pass'));
  for (const marker of ['body.light header', 'body.light .zm-apps-hero .lead',
    'body.light table', 'body.light :is(input,select,textarea)', 'body.light .zm-bottom-nav a',
    'color:#16233f!important', 'color:#3d4f73!important']) {
    assert.ok(light.includes(marker), 'light mode missing ' + marker);
  }
});

test('subject cards use subject photos, never letter heads', () => {
  const home = read('index.html');
  assert.ok(!home.includes('zm-big'), 'letter heads are gone');
  for (const img of ['subject-philosophy.svg', 'subject-psychology.svg', 'subject-science.svg', 'subject-languages-code.svg', 'hero-brain.svg']) {
    assert.ok(existsSync(new URL('../assets/' + img, import.meta.url)), 'missing ' + img);
  }
  for (const img of ['subject-philosophy.svg', 'subject-psychology.svg', 'subject-science.svg', 'subject-languages-code.svg']) {
    assert.ok(home.includes(img), 'homepage missing ' + img);
  }
  const js = read('assets/zm-design-2026.js') + read('assets/zm-curriculum-bg.js');
  assert.ok(!js.includes('دخول الطالب'), 'public bottom nav labels are gone from the design layer');
});

test('light mode dark cards stay readable, portals tidied', () => {
  const css = read('assets/zm-design-2026.css');
  const tail = css.slice(css.indexOf('/* ===== portals + light exceptions'));
  for (const marker of ['.zm-lab-visual h3', 'header.hero h1', 'body main.card',
    '.zm-parent-summary .zm-game-card:last-child', 'body:has(> .zm-bottom-nav)']) {
    assert.ok(tail.includes(marker), 'portal/light pass missing ' + marker);
  }
  assert.ok(tail.includes('color:#fff!important'), 'dark card text stays white in light mode');
});

test('teacher card is rounded with a clear circular portrait', () => {
  const css = read('assets/zm-design-2026.css');
  const tail = css.slice(css.indexOf('/* teacher card: rounded card'));
  for (const marker of ['.teacher-directory-card{border-radius:30px!important',
    'border-radius:50%!important', 'transform:scale(1.93)!important',
    'transform-origin:57% 16%!important', '.zm-teacher-ad{border-radius:26px!important}']) {
    assert.ok(tail.includes(marker), 'teacher card pass missing ' + marker);
  }
});

test('skins: grand default, device mode, five skins replace free colouring', () => {
  const css = read('assets/zm-design-2026.css');
  const js = read('assets/zm-design-2026.js') + read('assets/zm-curriculum-bg.js');
  for (const skin of ['grand', 'mature', 'clean', 'neon', 'playful']) {
    assert.ok(css.includes('data-zm-skin="' + skin + '"][data-zm-mode="dark"]'), skin + ' dark');
    assert.ok(css.includes('data-zm-skin="' + skin + '"][data-zm-mode="light"]'), skin + ' light');
  }
  for (const name of ['العظمة', 'الشبابي الناضج', 'الأبيض النظيف', 'النيون البنفسجي', 'المرح الشبابي', 'حسب الجهاز']) {
    assert.ok(js.includes(name), 'picker missing ' + name);
  }
  assert.ok(js.includes("matchMedia('(prefers-color-scheme: light)')"), 'mode follows device');
  assert.ok(js.includes("addEventListener('change', onDevice)"), 'live device mode change');
  assert.ok(js.includes('__openStudentCustomize = zmOpenPicker'), 'student free colouring replaced');
  assert.ok(js.includes("page === 'admin.html'"), 'admin free colouring replaced');
  for (const page of ['index.html', 'student.html', 'teacher.html', 'parent.html', 'admin.html', 'apps.html']) {
    assert.ok(read(page).includes('ZM skins: open on grand'), page + ' early skin script');
  }
});

test('curriculum background art: grade+subject+term table, daily rotation, admin editor', () => {
  const js = read('assets/zm-design-2026.js') + read('assets/zm-curriculum-bg.js');
  for (const marker of ['ZM_CURRICULUM', 'philosophy-1sec', 'psychology-2sec', 'science-4prim',
    'سقراط والتساؤل الفلسفي', 'شجرة الحياة والأخلاق البيئية', 'zmDayLesson', 'zmCurrEditor',
    'صورة درس النهاردة من منهجك', '/api/public/settings']) {
    assert.ok(js.includes(marker), 'curriculum js missing ' + marker);
  }
  const css = read('assets/zm-design-2026.css');
  assert.ok(css.includes('.zm-curr-bg'), 'curriculum background layer styled');
  assert.ok(css.includes('.zm-curr-chip'), 'curriculum chip styled');
  assert.ok(css.includes(':where(body>*:not(.zm-curr-bg)){position:relative;z-index:1}'), 'background photo paints under portal content');
  assert.ok(css.includes('rgba(4,6,16,.70)'), 'dark readability veil strengthened');
});

test('each skin changes the shape itself, not colours only (Ziad 2026-12-30)', () => {
  const css = read('assets/zm-design-2026.css');
  const shapes = css.slice(css.indexOf('Skin SHAPES'));
  for (const marker of [
    'html[data-zm-skin="grand"]', '999px 999px 28px 28px', "'Amiri'",
    'repeating-linear-gradient(90deg', // grand column bottom bar
    'html[data-zm-skin="mature"]', 'grid-column:1/-1', 'border-radius:999px', // bento + floating bar
    'html[data-zm-skin="clean"]', 'border-bottom:1px solid var(--zm-line)', 'box-shadow:none', // divider list
    'html[data-zm-skin="neon"]', 'clip-path:polygon(18px 0', 'translateY(14px)', "'Changa'", // clipped + staggered
    'html[data-zm-skin="playful"]', 'rotate(-1.3deg)', 'border:3px solid var(--zm-line)', // tilted stickers
    'data-zm-skin-pick="grand"', 'data-zm-skin-pick="playful"', // picker options carry each shape
  ]) assert.ok(shapes.includes(marker), 'skin shape missing ' + marker);
});

test('curriculum art is lesson-level, all grades/subjects, rich images on demand', () => {
  const js = read('assets/zm-design-2026.js') + read('assets/zm-curriculum-bg.js');
  for (const marker of ['ZM_CURR_META', 'schoolYear', 'annualReview', 'ZM_GRADES', 'ZM_TABLE',
    "'prim1'", "'prim6'", "'prep3'", "'sec3'", 'zmDayLesson', 'zmLoadImg',
    'assets/curr/img-', 'صورة درس النهاردة من منهجك', 'ابن خلدون ونشأة علم الاجتماع',
    'التعلّم وجرس بافلوف والمتاهة', 'ميزان المنطق والقضايا']) {
    assert.ok(js.includes(marker), 'lesson curriculum missing ' + marker);
  }
  for (const key of ['philosophy-t1', 'philosophy-t2', 'philosophy-logic', 'philosophy-ethics',
    'psychology-t1', 'psychology-t2', 'science4-t1', 'science4-t2']) {
    const img = read('assets/curr/img-' + key + '.js');
    assert.ok(img.includes("ZM_CURR_IMG['" + key + "']"), key + ' image file');
    assert.ok(img.includes('data:image/webp;base64,'), key + ' compressed webp');
    assert.ok(img.length < 160000, key + ' stays light for phones');
  }
  const css = read('assets/zm-design-2026.css');
  assert.ok(css.includes('.zm-curr-has-photo'), 'rich photo layer styled');
  assert.ok(css.includes('data-zm-mode="light"] .zm-curr-bg.zm-curr-has-photo::after'), 'light readability veil');
});

test('rich lesson art covers every grade and subject, no skeleton fallback', () => {
  const js = read('assets/zm-design-2026.js') + read('assets/zm-curriculum-bg.js');
  assert.ok(!js.includes('skeleton: true'), 'no skeleton subjects remain');
  assert.ok(js.includes('ZM_BANKS') && js.includes('zmBuildEntry'), 'lesson banks build every entry');
  const families = ['arabic', 'math', 'english', 'religion', 'multi', 'science', 'social',
    'ict', 'vocational', 'physics', 'chemistry', 'biology', 'history', 'geography',
    'secondlang', 'geology', 'philosophy', 'psychology'];
  for (const family of families) {
    for (const term of [1, 2]) {
      const key = family + '-t' + term;
      const img = read('assets/curr/img-' + key + '.js');
      assert.ok(img.includes("ZM_CURR_IMG['" + key + "']"), key + ' image file');
      assert.ok(img.includes('data:image/webp;base64,'), key + ' compressed webp');
      assert.ok(img.length < 160000, key + ' stays light for phones');
    }
  }
});

test('user backgrounds: picker, presets, own photo, none, saved choice (Ziad 2026-12-30)', () => {
  const js = read('assets/zm-design-2026.js') + read('assets/zm-curriculum-bg.js');
  for (const marker of ['ZM_BG_PRESETS', 'zmBgPref', 'zmPaintBackground', 'zmBgPicker',
    'خلفية البوابة', 'صورة منهج الدرس', 'من غير خلفية', 'صورتي أنا',
    'zm-academy-bg', 'zm-academy-bg-custom', 'درس النهاردة تلقائي',
    'اعرض الدرس ده', 'never uploaded']) {
    assert.ok(js.includes(marker), 'user background missing ' + marker);
  }
  const css = read('assets/zm-design-2026.css');
  for (const marker of ['.zm-bg-grid', '.zm-bg-option', '.zm-curr-img']) {
    assert.ok(css.includes(marker), 'user background css missing ' + marker);
  }
});

test('role backgrounds: teacher subject, parent, admin (Ziad 2026-12-31)', () => {
  const js = read('assets/zm-design-2026.js') + read('assets/zm-curriculum-bg.js');
  for (const marker of ['zmPaintTeacher', 'zmPaintParent', 'zmPaintAdmin',
    'zmTeacherEntries', 'خلفية موادك النهاردة', 'متابعة ابنك النهاردة',
    'لوحة قيادة المنصة', 'role-parent', 'role-admin', 'zmShowSplit']) {
    assert.ok(js.includes(marker), 'role background missing ' + marker);
  }
  for (const key of ['role-parent', 'role-admin']) {
    const img = read('assets/curr/img-' + key + '.js');
    assert.ok(img.includes("ZM_CURR_IMG['" + key + "']"), key + ' image registered');
    assert.ok(img.length < 160000, key + ' stays light for phones');
  }
  const css = read('assets/zm-design-2026.css');
  assert.ok(css.includes('.zm-curr-half'), 'split role background styled');
});
