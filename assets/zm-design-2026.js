/* ZM Academy 2026 design layer — navigation/presentation helpers only.
   No authentication, security or permission logic is changed here. */
(() => {
  'use strict';
  const page = (location.pathname.split('/').pop() || 'index.html').toLowerCase();

/* ===== ZM skins (Ziad decision 2026-12-29) =====
     Opens on «العظمة» always; light/dark follows the device unless the
     user picks a mode; the five skins replace free colour customisation
     inside student/teacher/parent/admin. Public pages stay on العظمة. */
  const ZM_SKINS = [
    ['grand', 'العظمة', 'قوس معبد وكروت مقوّسة', '#0a0906', '#d9a441'],
    ['mature', 'الشبابي الناضج', 'بلاطات بينتو وشريط عائم', '#0b1220', '#2dd4bf'],
    ['clean', 'الأبيض النظيف', 'قائمة بسطور فاصلة', '#f6fbf8', '#059669'],
    ['neon', 'النيون البنفسجي', 'زوايا مقصوصة وشبكة مضيئة', '#160a33', '#a78bfa'],
    ['playful', 'المرح الشبابي', 'ملصقات مائلة بحدود تقيلة', '#fff3c4', '#ec4899']
  ];
  const ZM_INSIDE = ['student.html', 'teacher.html', 'parent.html', 'admin.html'];
  const zmStore = {
    get(k) { try { return localStorage.getItem(k); } catch (_) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (_) {} }
  };
  const zmMedia = window.matchMedia('(prefers-color-scheme: light)');
  const zmSkin = () => {
    if (!ZM_INSIDE.includes(page)) return 'grand';
    const s = zmStore.get('zm-academy-skin');
    return ZM_SKINS.some(x => x[0] === s) ? s : 'grand';
  };
  const zmModePref = () => {
    const m = zmStore.get('zm-academy-mode-pref');
    return (m === 'light' || m === 'dark') ? m : 'auto';
  };
  const zmMode = () => zmModePref() === 'auto' ? (zmMedia.matches ? 'light' : 'dark') : zmModePref();
  let zmApplying = false;
  function zmApply() {
    zmApplying = true;
    const mode = zmMode(), skin = zmSkin(), root = document.documentElement;
    root.setAttribute('data-zm-skin', skin);
    if (window.__zmFontsReady) zmLoadFonts([ZM_FONT_SKIN[skin]]);
    root.setAttribute('data-zm-mode', mode);
    root.setAttribute('data-zm-mode-pref', zmModePref());
    root.style.colorScheme = mode;
    if (document.body) {
      document.body.classList.toggle('light', mode === 'light');
      document.body.dataset.theme = mode;
      document.body.dataset.zmMode = mode;
      document.body.dataset.zmSkin = skin;
    }
    document.querySelectorAll('.theme-label').forEach(el => { el.textContent = mode === 'light' ? 'الوضع الداكن' : 'الوضع الفاتح'; });
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = mode === 'light' ? '#f7f1e3' : '#0a0906';
    zmApplying = false;
  }
  try {
    zmApply();
    /* Device mode changes live while the page is open (auto only). */
    const onDevice = () => { if (zmModePref() === 'auto') zmApply(); };
    if (zmMedia.addEventListener) zmMedia.addEventListener('change', onDevice);
    else if (zmMedia.addListener) zmMedia.addListener(onDevice);
    /* Older per-page theme code must not override the decision. */
    new MutationObserver(() => {
      if (zmApplying) return;
      if (document.documentElement.getAttribute('data-zm-mode') !== zmMode() ||
          document.documentElement.getAttribute('data-zm-skin') !== zmSkin()) zmApply();
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-zm-mode', 'data-zm-skin'] });
    /* Existing light/dark buttons become a manual mode choice. */
    document.addEventListener('click', e => {
      const btn = e.target.closest && e.target.closest('#themeToggle,#themeToggleBtn,#themeBtn,.zm26-theme');
      if (!btn) return;
      e.preventDefault(); e.stopPropagation();
      zmStore.set('zm-academy-mode-pref', zmMode() === 'light' ? 'dark' : 'light');
      zmApply(); zmPaintPicker();
    }, true);
    /* Pages without their own toggle get one (public pages included). */
    if (!document.getElementById('themeToggle') && !document.getElementById('themeToggleBtn') &&
        !document.getElementById('themeBtn') && !document.querySelector('.theme-toggle')) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'theme-toggle zm26-theme';
      btn.setAttribute('aria-label', 'تبديل الوضع الداكن والفاتح');
      btn.textContent = zmMode() === 'light' ? 'الوضع الداكن' : 'الوضع الفاتح';
      btn.style.cssText = 'padding:9px 14px;border-radius:999px;font-weight:800;cursor:pointer;min-height:44px';
      const slot = document.querySelector('.zm-topbar-actions, header .nav, .topbar, .zm-appbar-actions, .zm-appbar');
      if (slot) { btn.classList.add('zm26-theme-inline'); slot.appendChild(btn); }
      else { btn.classList.add('zm26-theme-fixed'); document.body.appendChild(btn); }
    }
  } catch (_) {}


  /* ===== Fast first paint (Ziad 2026-12-31) =====
     Content and buttons first: web fonts load after the first paint
     (only Cairo + the active skin's heading font; the rest load when
     the skins sheet opens), never as a render-blocking @import. */
  const ZM_FONT_SKIN = { grand: 'Amiri:wght@400;700', mature: 'El+Messiri:wght@500;700',
    clean: 'IBM+Plex+Sans+Arabic:wght@400;600;700', neon: 'Changa:wght@500;700;800',
    playful: 'Baloo+Bhaijaan+2:wght@500;700;800' };
  const zmFontsLoaded = new Set();
  const zmLoadFonts = families => {
    const want = families.filter(f => f && !zmFontsLoaded.has(f));
    if (!want.length) return;
    want.forEach(f => zmFontsLoaded.add(f));
    const pre = document.createElement('link');
    pre.rel = 'preconnect'; pre.href = 'https://fonts.gstatic.com'; pre.crossOrigin = '';
    document.head.appendChild(pre);
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'https://fonts.googleapis.com/css2?family=' + want.join('&family=') + '&display=swap';
    document.head.appendChild(link);
  };
  const zmAfterPaint = fn => {
    if (window.requestIdleCallback) requestIdleCallback(fn, { timeout: 1200 });
    else setTimeout(fn, 60);
  };
  zmAfterPaint(() => { window.__zmFontsReady = true; zmLoadFonts(['Cairo:wght@400;600;700;800', ZM_FONT_SKIN[zmSkin()]]); });

  /* Skin picker inside the four portals — replaces free colouring. */
  let zmSheet = null;
  function zmPaintPicker() {
    if (!zmSheet) return;
    zmSheet.querySelectorAll('[data-zm-skin-pick]').forEach(b =>
      b.classList.toggle('is-active', b.dataset.zmSkinPick === zmSkin()));
    zmSheet.querySelectorAll('[data-zm-mode-pick]').forEach(b =>
      b.classList.toggle('is-active', b.dataset.zmModePick === zmModePref()));
  }
  function zmOpenPicker() {
    zmLoadFonts(Object.values(ZM_FONT_SKIN));
    if (!zmSheet) {
      zmSheet = document.createElement('div');
      zmSheet.className = 'zm-skin-sheet';
      zmSheet.id = 'zmSkinSheet';
      zmSheet.setAttribute('role', 'dialog');
      zmSheet.setAttribute('aria-label', 'اختيار سمة الأكاديمية');
      zmSheet.innerHTML =
        '<div class="zm-skin-card"><div class="zm-skin-head"><h3>السمات والخلفيات</h3>' +
        '<button type="button" class="zm-skin-close" aria-label="إغلاق">×</button></div>' +
        '<p class="zm-skin-note">اختار سمة واحدة وخلفية على ذوقك، والفاتح والغامق على حسب جهازك أو ثبّته بنفسك.</p>' +
        '<div class="zm-skin-grid">' +
        ZM_SKINS.map(s =>
          '<button type="button" class="zm-skin-option" data-zm-skin-pick="' + s[0] + '">' +
          '<span class="zm-skin-swatch" style="background:linear-gradient(135deg,' + s[3] + ' 55%,' + s[4] + ')"></span>' +
          '<b>' + s[1] + '</b><small>' + s[2] + '</small></button>').join('') +
        '</div><div class="zm-skin-modes" role="group" aria-label="وضع العرض">' +
        '<button type="button" data-zm-mode-pick="auto">حسب الجهاز</button>' +
        '<button type="button" data-zm-mode-pick="light">فاتح</button>' +
        '<button type="button" data-zm-mode-pick="dark">غامق</button></div>' +
        '<div id="zmBgPicker"></div></div>';
      document.body.appendChild(zmSheet);
      zmSheet.addEventListener('click', e => {
        if (e.target === zmSheet || e.target.closest('.zm-skin-close')) { zmSheet.hidden = true; return; }
        const skinBtn = e.target.closest('[data-zm-skin-pick]');
        if (skinBtn) { zmStore.set('zm-academy-skin', skinBtn.dataset.zmSkinPick); zmApply(); zmPaintPicker(); return; }
        const modeBtn = e.target.closest('[data-zm-mode-pick]');
        if (modeBtn) { zmStore.set('zm-academy-mode-pref', modeBtn.dataset.zmModePick); zmApply(); zmPaintPicker(); }
      });
    }
    zmSheet.hidden = false;
    zmPaintPicker();
    if (window.__zmBgMount) window.__zmBgMount();
    else if (window.__zmLoadCurriculum) window.__zmLoadCurriculum().then(() => { if (window.__zmBgMount) window.__zmBgMount(); });
  }
  window.__openZmSkins = zmOpenPicker;
  try {
    if (ZM_INSIDE.includes(page)) {
      const ensureSkinBtn = () => {
        const slot = document.querySelector('.zm-topbar-actions, .zm-appbar-actions, .topbar');
        if (slot && !slot.querySelector('.zm-skin-btn')) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'zm-skin-btn';
          btn.textContent = 'السمات والخلفيات';
          btn.setAttribute('aria-label', 'اختيار سمة وخلفية الأكاديمية');
          btn.addEventListener('click', zmOpenPicker);
          slot.appendChild(btn);
        }
        if (page === 'student.html' && window.__openStudentCustomize !== zmOpenPicker) {
          window.__openStudentCustomize = zmOpenPicker;
        }
      };
      ensureSkinBtn();
      /* Portals build their topbar after login; add the button when it appears. */
      let zmSkinBtnTimer = null;
      new MutationObserver(() => { if (zmSkinBtnTimer) return; zmSkinBtnTimer = setTimeout(() => { zmSkinBtnTimer = null; ensureSkinBtn(); }, 400); }).observe(document.body, { childList: true, subtree: true });
      /* Student free-colour customisation is replaced by the skins. */
      if (page === 'student.html') {
        window.__openStudentCustomize = zmOpenPicker;
        const setBtn = document.getElementById('zmSettingsBtn');
        if (setBtn) { setBtn.title = 'سمات الأكاديمية'; setBtn.setAttribute('aria-label', 'سمات الأكاديمية'); }
        const killPalette = () => document.querySelectorAll('.zm-full-palette').forEach(el => {
          if (el.dataset.zmSkinned) return;
          el.dataset.zmSkinned = '1';
          el.innerHTML = '<p class="muted">السمات الخمسة مكان تخصيص الألوان: العظمة، الشبابي الناضج، الأبيض النظيف، النيون البنفسجي، المرح الشبابي.</p>' +
            '<button type="button" class="zm-skin-open">اختيار السمة</button>';
          el.querySelector('.zm-skin-open').addEventListener('click', zmOpenPicker);
        });
        killPalette();
        let zmPaletteTimer = null;
        new MutationObserver(() => { if (zmPaletteTimer) return; zmPaletteTimer = setTimeout(() => { zmPaletteTimer = null; killPalette(); }, 400); }).observe(document.body, { childList: true, subtree: true });
      }
      /* Admin free-colour inputs are replaced by the skins too. */
      if (page === 'admin.html') {
        document.querySelectorAll('#sec-theme input[type="color"], #sec-homepage input[type="color"]').forEach(inp => {
          const row = inp.closest('.row'); if (row) row.style.display = 'none';
        });
      }
    }
  } catch (_) {}

  /* Homepage: clear portal actions + teacher-ad spaces (admin-managed ads
     keep loading into their existing slots above). */
  if (page === 'index.html' || page === '') {
    const teachers = document.getElementById('teachers');
    if (teachers && !document.getElementById('teacherAds')) {
      const sec = document.createElement('section');
      sec.id = 'teacherAds';
      sec.setAttribute('aria-label', 'إعلانات المدرسين');
      sec.innerHTML =
        '<div class="container"><div class="section-head"><div class="eyebrow">TEACHER ADS</div>' +
        '<h2>إعلانات المدرسين</h2><p>مساحات إعلانية لمدرسين الأكاديمية</p></div>' +
        '<div class="zm-teacher-ads">' +
        '<div class="zm-teacher-ad"><b>مكانك هنا يا مستر</b><p>اعلن عن مادتك ومواعيدك لطلاب الأكاديمية</p>' +
        '<a class="btn" href="https://wa.me/201115336341" target="_blank" rel="noopener noreferrer">احجز مساحتك</a></div>' +
        '</div></div>';
      teachers.after(sec);
    }
  }

  /* No bottom navigation on public pages or the download page (Ziad):
     the bottom bar lives inside only, in the student/parent dashboards,
     which carry their own internal bar in their HTML. */

  /* Assistant lives inside only (student dashboard / admin control panel):
     strip any public assistant link, and keep the approved original academy
     logo everywhere (never an older logo from saved homepage settings). */
  try {
    const inside = ['student.html', 'admin.html', 'assistant.html', 'teacher.html', 'parent.html'];
    if (!inside.includes(page)) {
      document.querySelectorAll('a[href*="assistant.html"]').forEach(a => a.remove());
    }
    const LOGO = './assets/brand-logo.png?v=2026';
    const fixLogo = img => {
      const src = img.getAttribute('src') || '';
      if ((img.closest('.brand, .brand-link, .zm-side-brand, .ai-side, .ai-head, .ai-welcome') || img.classList.contains('logo-large') || src.includes('brand-logo')) && !src.includes('brand-logo.png?v=2026')) {
        img.src = LOGO;
      }
    };
    document.querySelectorAll('img').forEach(fixLogo);
    new MutationObserver(muts => muts.forEach(m => {
      if (m.type === 'attributes' && m.target.tagName === 'IMG') fixLogo(m.target);
      m.addedNodes && m.addedNodes.forEach(n => {
        if (n.nodeType !== 1) return;
        if (!inside.includes(page)) {
          if (n.tagName === 'A' && (n.getAttribute('href') || '').includes('assistant.html')) n.remove();
          n.querySelectorAll && n.querySelectorAll('a[href*="assistant.html"]').forEach(a => a.remove());
        }
        if (n.tagName === 'IMG') fixLogo(n);
        n.querySelectorAll && n.querySelectorAll('img').forEach(fixLogo);
      });
    })).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
  } catch (_) {}

  /* Homepage hero search: filters the subject cards in place. */
  try {
    const form = document.getElementById('zmHeroSearch');
    if (form) form.addEventListener('submit', e => {
      e.preventDefault();
      const q = (document.getElementById('zmHeroSearchInput').value || '').trim();
      document.querySelectorAll('.zm-subject').forEach(card => {
        card.hidden = !!q && !(card.dataset.search || '').includes(q) && !card.textContent.includes(q);
      });
      document.getElementById('subjects')?.scrollIntoView({ behavior: 'smooth' });
    });
  } catch (_) {}

  /* Thinking lab: three quick questions with instant explanation. */
  try {
    const labQ = document.getElementById('zmLabQ');
    if (labQ) {
      const questions = [
        { q: 'لو كل الطلاب المجتهدين بينجحوا، وأحمد طالب مجتهد، يبقى أحمد...؟',
          opts: ['هينجح', 'مش هيذاكر', 'مش معروف'], right: 0,
          why: 'ده استدلال منطقي: من قاعدة عامة وحالة خاصة بنوصل لنتيجة أكيدة.' },
        { q: 'إيه أول خطوة صح لما تحس بتوتر قبل الامتحان؟',
          opts: ['تسيب المذاكرة خالص', 'ترتب أفكارك وتبدأ بأسهل جزء', 'تشرب قهوة كتير'], right: 1,
          why: 'ترتيب الأفكار بيقلل التوتر، والبداية السهلة بتديلك دفعة تكمل.' },
        { q: 'الذاكرة بتثبت المعلومة أكتر لما...؟',
          opts: ['تقراها مرة واحدة بسرعة', 'تربطها بمثال من حياتك وتراجعها', 'تحفظها من غير فهم'], right: 1,
          why: 'الربط بمثال والمراجعة المتكررة بيحولوا المعلومة لفهم ثابت.' }
      ];
      let i = 0, score = 0;
      const optsEl = document.getElementById('zmLabOpts');
      const fb = document.getElementById('zmLabFeedback');
      const next = document.getElementById('zmLabNext');
      const step = document.getElementById('zmLabStep');
      const scoreEl = document.getElementById('zmLabScore');
      const render = () => {
        const cur = questions[i];
        step.textContent = 'السؤال ' + (i + 1) + ' من ' + questions.length;
        scoreEl.textContent = 'النقاط: ' + score;
        labQ.textContent = cur.q;
        fb.hidden = true; next.hidden = true;
        optsEl.innerHTML = '';
        cur.opts.forEach((text, idx) => {
          const b = document.createElement('button');
          b.type = 'button'; b.textContent = text;
          b.addEventListener('click', () => {
            const ok = idx === cur.right;
            if (ok) score += 10;
            [...optsEl.children].forEach((c, j) => { c.disabled = true; if (j === cur.right) c.classList.add('right'); });
            if (!ok) b.classList.add('wrong');
            fb.textContent = (ok ? 'صح! ' : 'مش دي. ') + cur.why;
            fb.hidden = false;
            scoreEl.textContent = 'النقاط: ' + score;
            next.textContent = i === questions.length - 1 ? 'العب تاني' : 'السؤال اللي بعده';
            next.hidden = false;
          });
          optsEl.appendChild(b);
        });
      };
      next.addEventListener('click', () => { i = (i + 1) % questions.length; if (i === 0) score = 0; render(); });
      render();
    }
  } catch (_) {}

  /* Student dashboard: organised gamified strip from the real progress stat.
     Points/badges derive from the student's own progress, nothing invented. */
  try {
    if (page === 'student.html' && !document.querySelector('.zm-game')) {
      const anchor = document.querySelector('.zm-stats') || document.querySelector('.zm-welcome');
      if (anchor) {
        const strip = document.createElement('div');
        strip.className = 'zm-game';
        strip.setAttribute('aria-label', 'نقاطي وسلسلة المذاكرة والشارات');
        strip.innerHTML =
          '<div class="zm-game-card"><b id="zmGamePoints">٠</b><span>نقطة من تقدمك الدراسي</span></div>' +
          '<div class="zm-game-card"><b>🔥</b><span>سلسلة مذاكرة: كمّل درس النهاردة وابدأ سلسلتك</span></div>' +
          '<div class="zm-game-card"><b id="zmGameGoal">هدف الأسبوع</b><span>خلّص درس واحد على الأقل الأسبوع ده</span></div>' +
          '<div class="zm-game-card"><b id="zmGameBadge">🏅</b><span id="zmGameBadgeText">شارتك بتظهر مع تقدمك</span></div>';
        anchor.after(strip);
        const paint = () => {
          const pct = parseInt((document.getElementById('statProgress')?.textContent || '0'), 10) || 0;
          const pts = document.getElementById('zmGamePoints');
          if (pts) pts.textContent = String(pct * 10);
          const badge = document.getElementById('zmGameBadgeText');
          if (badge) badge.textContent = pct >= 75 ? 'شارة المتفوق: قربت تخلص' : pct >= 40 ? 'شارة النشيط: ماشي صح' : pct > 0 ? 'شارة البداية: أول خطوة اتاخدت' : 'شارتك بتظهر مع تقدمك';
        };
        paint();
        const stat = document.getElementById('statProgress');
        if (stat) new MutationObserver(paint).observe(stat, { childList: true, characterData: true, subtree: true });
      }
    }
  } catch (_) {}

  /* Parent portal: summary strip + internal bar only after login.
     Before login the parent sees the login first, nothing internal. */
  try {
    if (page === 'parent.html') {
      const guest = () => { try { return !localStorage.getItem('zm_parent_token'); } catch (_) { return true; } };
      const paintGuest = () => document.body.classList.toggle('zm-parent-guest', guest());
      paintGuest(); setInterval(paintGuest, 800);
    }
    if (page === 'parent.html' && !document.querySelector('.zm-parent-summary')) {
      const main = document.querySelector('.zm-main');
      const title = main?.querySelector('.zm-page-title')?.closest('div');
      if (main && title) {
        const strip = document.createElement('div');
        strip.className = 'zm-parent-summary';
        strip.setAttribute('aria-label', 'ملخص ابنك');
        strip.innerHTML =
          '<div class="zm-game-card"><b>ملخص ابنك</b><span>آخر درجة وآخر حضور وتقدمه، من قسم الملخص تحت</span></div>' +
          '<div class="zm-game-card"><b>الإشعارات</b><span>تنبيهات النتائج والحضور والدفع توصلك على موبايلك</span></div>' +
          '<div class="zm-game-card"><b>المتابعة</b><span>اختر الطالب من تحت وشوف ملفه الدراسي كامل</span></div>';
        title.after(strip);
      }
    }
  } catch (_) {}


  /* Curriculum/role backgrounds live in zm-curriculum-bg.js and load
     after first paint, inside portals only (perf 2026-12-31): the
     table is most of this file's weight and public pages never need
     it before buttons show. */
  window.__zmBgDeps = { page, zmStore, ZM_INSIDE, zmAfterPaint };
  let zmCurrPromise = null;
  const zmLoadCurriculum = () => {
    if (window.ZM_CURRICULUM_INFO) return Promise.resolve();
    if (!zmCurrPromise) zmCurrPromise = new Promise(resolve => {
      const s = document.createElement('script');
      s.src = 'assets/zm-curriculum-bg.js?v=20261231d';
      s.onload = () => resolve();
      s.onerror = () => { zmCurrPromise = null; resolve(); };
      document.head.appendChild(s);
    });
    return zmCurrPromise;
  };
  window.__zmLoadCurriculum = zmLoadCurriculum;
  if (ZM_INSIDE.includes(page) || page === 'materials.html' ||
      page === 'philosophy-logic-1sec.html' || page === 'psychology-sociology-2sec.html') {
    // Buttons and content first: the background table + image must not
    // compete with the portal's own data on a slow phone connection.
    const zmBgLater = () => setTimeout(() => zmAfterPaint(zmLoadCurriculum), 1500);
    if (document.readyState === 'complete') zmBgLater();
    else window.addEventListener('load', zmBgLater, { once: true });
    setTimeout(zmLoadCurriculum, 6000);
  }

  /* ===== Inside polish (Ziad 2026-12-30) ===== */
  try {
    /* Paid ad: a broken ad image must not leave a giant empty black box.
       Remove the media area; the card becomes a compact text banner.
       No ad at all keeps the slot hidden (existing loader behaviour). */
    const fixAds = () => {
      document.querySelectorAll('.zm-paid-media').forEach(media => {
        const drop = () => { const list = media.closest('#zm-paid-ads-list'); media.remove(); if (list) list.style.height = 'auto'; };
        const els = media.querySelectorAll('img,video');
        if (!els.length) { drop(); return; }
        els.forEach(el => {
          if (!el.dataset.zmAdWatch) { el.dataset.zmAdWatch = '1'; el.addEventListener('error', drop);
            if (el.tagName === 'IMG') setTimeout(() => { if (!el.naturalWidth) drop(); }, 4000); }
          if (el.tagName === 'IMG' && el.complete && el.naturalWidth === 0 && el.src) drop();
        });
      });
    };
    fixAds();
    let adTimer = null;
    new MutationObserver(() => {
      if (adTimer) return;
      adTimer = setTimeout(() => { adTimer = null; fixAds(); }, 600);
    }).observe(document.body, { childList: true, subtree: true });

    /* Assistant floating button tucks away while scrolling down and
       returns when scrolling stops or goes up, so it never sits over
       important buttons during a scroll. */
    let lastY = window.scrollY, tuckTimer = null;
    const fabs = () => document.querySelectorAll('#zmPlatBtn,#zmRoleAiBtn');
    window.addEventListener('scroll', () => {
      const y = window.scrollY;
      if (y > lastY + 4 && y > 120) fabs().forEach(b => b.classList.add('zm-fab-tucked'));
      else if (y < lastY - 4) fabs().forEach(b => b.classList.remove('zm-fab-tucked'));
      lastY = y;
      clearTimeout(tuckTimer);
      tuckTimer = setTimeout(() => fabs().forEach(b => b.classList.remove('zm-fab-tucked')), 900);
    }, { passive: true });

    /* Teacher portal: every section opens/closes on its own. On the
       phone only the roster section starts open, so the page is short
       and smooth; nothing is removed. Bottom/side nav opens its section. */
    if (page === 'teacher.html') {
      const ids = ['portal', 'contentBox', 'examBox', 'tVideoBox', 'attendanceBox', 'cardRequestBox', 'profileBox', 'tAiCard'];
      const phone = window.matchMedia('(max-width:760px)').matches;
      const paintToggle = sec => {
        const btn = sec.querySelector('.zm-sec-toggle');
        if (!btn) return;
        const closed = sec.classList.contains('zm-sec-collapsed');
        btn.textContent = closed ? 'عرض ▾' : 'إخفاء ▴';
        btn.setAttribute('aria-expanded', closed ? 'false' : 'true');
      };
      ids.forEach(id => {
        const sec = document.getElementById(id);
        if (!sec || sec.querySelector('.zm-sec-toggle')) return;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'zm-sec-toggle';
        btn.setAttribute('aria-label', 'فتح أو إغلاق القسم');
        btn.addEventListener('click', () => { sec.classList.toggle('zm-sec-collapsed'); paintToggle(sec); });
        sec.prepend(btn);
        if (phone && id !== 'portal') sec.classList.add('zm-sec-collapsed');
        paintToggle(sec);
      });
      document.addEventListener('click', e => {
        const nav = e.target.closest && e.target.closest('[data-goto]');
        if (!nav) return;
        const sec = document.getElementById(nav.dataset.goto);
        if (sec && sec.classList.contains('zm-sec-collapsed')) {
          sec.classList.remove('zm-sec-collapsed'); paintToggle(sec);
        }
      }, true);
    }
  } catch (_) {}


  /* ===== Keyboard: every writing field rises above the phone keyboard
     (Ziad 2026-12-31, re-fixed same day: the first version only did a
     delayed smooth scroll and added interactive-widget after load, so
     on his phone the field stayed hidden). Now: the meta ships in the
     HTML, the visual-viewport height is published as --zm-vv-h so
     full-height shells (assistant) shrink with the keyboard, fixed
     bottom bars/composers translate up by --zm-kb-h, and the focused
     field is scrolled instantly (not smooth) into the visible strip
     on focus, on every viewport change, and on a short poll while the
     keyboard animates. Admin, student, parent, teacher, assistant,
     search, messages, settings. ===== */
  try {
    const EDITABLE = 'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="file"]):not([type="button"]):not([type="submit"]), textarea, select, [contenteditable="true"], [contenteditable=""]';
    const rootEl = document.documentElement;
    let focusedField = null, pollTimer = null, baseH = window.innerHeight;
    const vv = () => window.visualViewport || null;
    const measure = () => {
      const v = vv();
      const viewH = v ? v.height : window.innerHeight;
      const viewTop = v ? (v.offsetTop || 0) : 0;
      if (!focusedField) baseH = Math.max(baseH, window.innerHeight, viewH + viewTop);
      const kbH = Math.max(0, Math.round(baseH - viewH - viewTop));
      rootEl.style.setProperty('--zm-vv-h', Math.round(viewH) + 'px');
      rootEl.style.setProperty('--zm-kb-h', kbH + 'px');
      rootEl.classList.toggle('zm-kb-open', !!focusedField && kbH > 60);
      return { viewH, viewTop, kbH };
    };
    const liftField = () => {
      if (!focusedField || !document.contains(focusedField)) return;
      const { viewH, viewTop } = measure();
      const bar = document.querySelector('.zm-bottom-nav,.bottom-nav,.zm-appbar-bottom');
      const barH = bar && getComputedStyle(bar).display !== 'none' ? bar.getBoundingClientRect().height : 0;
      const visibleBottom = viewTop + viewH - 16 - barH;
      const visibleTop = viewTop + 8;
      let rect = focusedField.getBoundingClientRect();
      /* Inner scrollers first (assistant thread, sheets, modals). */
      let node = focusedField.parentElement;
      while (node && node !== document.body) {
        const cs = getComputedStyle(node);
        if (node.scrollHeight > node.clientHeight + 4 && /(auto|scroll)/.test(cs.overflowY)) {
          const nr = node.getBoundingClientRect();
          const limit = Math.min(nr.bottom, visibleBottom);
          if (rect.bottom > limit) { node.scrollTop += rect.bottom - limit; rect = focusedField.getBoundingClientRect(); }
          if (rect.top < Math.max(nr.top, visibleTop)) { node.scrollTop -= Math.max(nr.top, visibleTop) - rect.top; rect = focusedField.getBoundingClientRect(); }
        }
        node = node.parentElement;
      }
      rect = focusedField.getBoundingClientRect();
      if (rect.bottom > visibleBottom) {
        window.scrollBy({ top: rect.bottom - visibleBottom, behavior: 'auto' });
      } else if (rect.top < visibleTop) {
        window.scrollBy({ top: rect.top - visibleTop, behavior: 'auto' });
      }
      /* Last resort if the page itself cannot scroll far enough
         (short page, fixed shell): pull the field's card up. */
      rect = focusedField.getBoundingClientRect();
      const card = focusedField.closest('.card,.ai-composer,.ai-box,form,section,main') || focusedField;
      if (rect.bottom > visibleBottom && card !== document.body) {
        card.style.transform = 'translateY(' + Math.round(visibleBottom - rect.bottom) + 'px)';
        card.dataset.zmKbLifted = '1';
      }
    };
    const clearLift = () => {
      document.querySelectorAll('[data-zm-kb-lifted]').forEach(el => {
        el.style.removeProperty('transform'); delete el.dataset.zmKbLifted;
      });
    };
    const startPoll = () => {
      clearInterval(pollTimer);
      let ticks = 0;
      pollTimer = setInterval(() => { liftField(); if (++ticks > 14) clearInterval(pollTimer); }, 90);
    };
    const onFocus = e => {
      if (e.target.matches && e.target.matches(EDITABLE)) {
        focusedField = e.target;
        baseH = Math.max(window.innerHeight, vv() ? vv().height + (vv().offsetTop || 0) : 0);
        measure();
        requestAnimationFrame(liftField);
        startPoll();
      }
    };
    document.addEventListener('focusin', onFocus, true);
    document.addEventListener('click', onFocus, true);
    document.addEventListener('focusout', e => {
      if (e.target === focusedField) {
        focusedField = null;
        clearInterval(pollTimer);
        clearLift();
        rootEl.classList.remove('zm-kb-open');
        rootEl.style.setProperty('--zm-kb-h', '0px');
        rootEl.style.setProperty('--zm-vv-h', Math.round(vv() ? vv().height : window.innerHeight) + 'px');
      }
    }, true);
    const onViewport = () => { measure(); if (focusedField) liftField(); };
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', onViewport, { passive: true });
      window.visualViewport.addEventListener('scroll', onViewport, { passive: true });
    }
    window.addEventListener('resize', onViewport, { passive: true });
    measure();
  } catch (_) {}

})();
