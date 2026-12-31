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
      new MutationObserver(ensureSkinBtn).observe(document.body, { childList: true, subtree: true });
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
        new MutationObserver(killPalette).observe(document.body, { childList: true, subtree: true });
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


  /* ===== Curriculum lesson art (Ziad decisions 2026-12-30) =====
     The rich background image changes with every LESSON, in every
     subject, from grade 1 primary to grade 3 secondary (Egyptian
     system). One curriculum table is the single source:
       grade -> subject -> term -> unit -> lessons[]
     Each lesson carries its own rich image key + focus point, so the
     background moves lesson by lesson (daily rotation picks today's
     lesson; the library switches with the term automatically).
     Annual review: ZM_CURR_META.schoolYear is checked every year
     against the ministry curriculum changes and the table updated;
     the admin panel can also override term/units/lessons at any time
     (saved in the existing public theme setting, no server change).
     Coverage: every grade/subject in the table is filled at lesson
     level. Related lessons share one rich painted image per subject
     family and term; each lesson carries its own focus point in that
     image, so the background changes lesson by lesson. Line art is
     only an instant placeholder while the rich image loads. */
  try {
    const ZM_CURR_META = { schoolYear: '2026/2027', reviewed: '2026-12-30',
      annualReview: 'كل سنة دراسية جديدة تتراجع تغيرات المناهج ويتعدّل الجدول' };
    const ZM_ART = {
      socrates: '<circle cx="50" cy="30" r="13"/><path d="M38 40q12 16 24 0l-3 22q-9 7-18 0z"/><path d="M30 78h40M36 78V62M64 78V62"/>',
      columns: '<path d="M14 22h72M20 22v44M38 22v44M56 22v44M74 22v44M12 74h76M18 14h64"/>',
      question: '<path d="M38 34a13 13 0 1 1 18 12c-5 3-6 6-6 11"/><circle cx="50" cy="72" r="3" fill="currentColor"/>',
      tree: '<path d="M50 88V52M50 52q-20-4-24-24M50 52q20-4 24-24M50 52V26"/><circle cx="26" cy="24" r="9"/><circle cx="74" cy="24" r="9"/><circle cx="50" cy="18" r="10"/>',
      leaf: '<path d="M78 20C46 22 24 42 22 76c34-2 54-24 56-56z"/><path d="M26 74C38 52 54 38 74 26"/>',
      dna: '<path d="M36 12q28 14 0 28t0 28 0 20M64 12q-28 14 0 28t0 28 0 20M40 20h20M38 40h24M40 60h20M42 80h16"/>',
      venn: '<circle cx="38" cy="50" r="24"/><circle cx="62" cy="50" r="24"/>',
      chip: '<rect x="30" y="30" width="40" height="40" rx="6"/><path d="M42 30V16M58 30V16M42 84V70M58 84V70M30 42H16M30 58H16M84 42H70M84 58H70"/><circle cx="50" cy="50" r="7"/>',
      brain: '<path d="M36 78a14 14 0 0 1-8-24 15 15 0 0 1 6-26 15 15 0 0 1 16-8v58zM64 78a14 14 0 0 0 8-24 15 15 0 0 0-6-26 15 15 0 0 0-16-8v58z"/>',
      people: '<circle cx="32" cy="34" r="10"/><circle cx="68" cy="34" r="10"/><path d="M14 80q4-24 18-24t18 24M50 80q4-24 18-24t18 24"/>',
      wave: '<path d="M8 34q14-16 28 0t28 0 28 0M8 56q14-16 28 0t28 0 28 0M8 78q14-16 28 0t28 0 28 0"/>',
      butterfly: '<path d="M50 30v44M50 44C34 22 12 26 16 44c3 14 22 12 34 4M50 44c16-22 38-18 34 0-3 14-22 12-34 4M50 60c-12 14-28 12-26 0M50 60c12 14 28 12 26 0"/>',
      sun: '<circle cx="50" cy="50" r="16"/><path d="M50 14v12M50 74v12M14 50h12M74 50h12M25 25l8 8M67 67l8 8M75 25l-8 8M33 67l-8 8"/>',
      nile: '<path d="M6 66q16-12 32 0t32 0 24 0M6 82q16-12 32 0t32 0 24 0"/><path d="M50 58V26M50 26q-16-12-26-4M50 26q16-12 26-4M50 26q0-16 10-20"/>',
      moon: '<path d="M66 14a38 38 0 1 0 20 52A30 30 0 0 1 66 14z"/><circle cx="76" cy="24" r="3" fill="currentColor"/>',
      magnet: '<path d="M30 16v34a20 20 0 0 0 40 0V16M30 16h16v20H30zM54 16h16v20H54z"/>',
      circuit: '<circle cx="24" cy="76" r="7"/><circle cx="76" cy="76" r="7"/><path d="M24 69V30h22l6-10 8 20 6-10h10v39M44 76h12"/>',
      heat: '<path d="M50 12q16 22 16 38a16 16 0 1 1-32 0q0-8 6-16 2 6 6 8-2-16 4-30z"/>',
      book: '<path d="M50 24q-14-10-32-8v58q18-2 32 8 14-10 32-8V16q-18-2-32 8zM50 24v58"/>',
      globe: '<circle cx="50" cy="50" r="36"/><path d="M14 50h72M50 14q16 18 0 72M50 14q-16 18 0 72"/>',
      flask: '<path d="M42 14h16M46 14v24L28 76a6 6 0 0 0 6 8h32a6 6 0 0 0 6-8L54 38V14"/><path d="M36 60h28"/>',
      atom: '<circle cx="50" cy="50" r="5" fill="currentColor"/><ellipse cx="50" cy="50" rx="38" ry="15"/><ellipse cx="50" cy="50" rx="38" ry="15" transform="rotate(60 50 50)"/><ellipse cx="50" cy="50" rx="38" ry="15" transform="rotate(120 50 50)"/>',
      pyramid: '<path d="M50 16L92 82H8zM50 16L38 82M50 16l14 66"/>',
      ruler: '<path d="M14 70L70 14l16 16L30 86zM30 62l8 8M42 50l8 8M54 38l8 8"/>'
    };
    /* Lesson = [title, richImageKey|null, focusPosition, lineArtKey].
       A null image means the lesson slot exists and its rich image is
       still being filled; line art shows meanwhile, never a blank. */
    const L = (t, img, pos, art) => ({ t, img: img || null, pos: pos || '50% 50%', art: art || 'question' });
    const ZM_CURRICULUM = [
      /* ===== Filled at lesson level with rich images ===== */
      { id: 'philosophy-1sec', grade: 'sec1', page: 'philosophy-logic-1sec.html', subject: 'الفلسفة والمنطق',
        terms: {
          1: [ { unit: 'نشأة الفلسفة والتساؤل', lessons: [
                 L('سقراط والتساؤل الفلسفي', 'philosophy-t1', '38% 55%', 'socrates'),
                 L('الأعمدة اليونانية ونشأة الفلسفة', 'philosophy-t1', '12% 45%', 'columns'),
                 L('علامة السؤال وطبيعة التفكير الفلسفي', 'philosophy-t1', '72% 32%', 'question') ] },
               { unit: 'المنطق والاستدلال', lessons: [
                 L('المنطق ودوائر الاستدلال', 'philosophy-logic', '50% 38%', 'venn'),
                 L('ميزان المنطق والقضايا', 'philosophy-logic', '30% 62%', 'venn'),
                 L('سلّم الاستدلال والبرهان', 'philosophy-logic', '78% 55%', 'columns') ] } ],
          2: [ { unit: 'الأخلاق والبيئة', lessons: [
                 L('شجرة الحياة والأخلاق البيئية', 'philosophy-ethics', '78% 40%', 'tree'),
                 L('الأخلاق البيوطبية والحمض النووي', 'philosophy-ethics', '22% 52%', 'dna'),
                 L('مفترق الطرق والقرار الأخلاقي', 'philosophy-ethics', '50% 68%', 'people') ] },
               { unit: 'المنطق الرياضي والذكاء الاصطناعي', lessons: [
                 L('دوائر المنطق الرياضي', 'philosophy-t2', '76% 48%', 'venn'),
                 L('الذكاء الاصطناعي والشريحة الذكية', 'philosophy-t2', '72% 38%', 'chip'),
                 L('شجرة الحياة والتفكير في المستقبل', 'philosophy-t2', '24% 55%', 'tree') ] } ]
        } },
      { id: 'psychology-2sec', grade: 'sec2', page: 'psychology-sociology-2sec.html', subject: 'علم النفس والاجتماع',
        terms: {
          1: [ { unit: 'علم النفس وعالم الطالب الداخلي', lessons: [
                 L('العقل وعملياته المعرفية', 'psychology-t1', '30% 48%', 'brain'),
                 L('الإدراك والذاكرة والانفعالات', 'psychology-t1', '55% 42%', 'wave'),
                 L('التعلّم وجرس بافلوف والمتاهة', 'psychology-t1', '68% 72%', 'brain') ] },
               { unit: 'الإنسان والمجتمع', lessons: [
                 L('الإنسان والمجتمع والجماعات', 'psychology-t1', '72% 50%', 'people'),
                 L('التفاعل الاجتماعي والتوافق', 'psychology-t1', '82% 40%', 'people') ] } ],
          2: [ { unit: 'علم الاجتماع وابن خلدون', lessons: [
                 L('ابن خلدون ونشأة علم الاجتماع', 'psychology-t2', '26% 45%', 'people'),
                 L('المدينة والسوق والحياة الاجتماعية', 'psychology-t2', '55% 68%', 'people'),
                 L('العولمة وكرة العالم المتصل', 'psychology-t2', '72% 32%', 'globe') ] },
               { unit: 'الشخصية والتوافق', lessons: [
                 L('الشخصية ونموها', 'psychology-t1', '26% 62%', 'brain'),
                 L('التوافق النفسي والاجتماعي', 'psychology-t2', '50% 82%', 'wave') ] } ]
        } },
      { id: 'science-4prim', grade: 'prim4', page: '', subject: 'العلوم',
        terms: {
          1: [ { unit: 'الطبيعة والكائنات الحية', lessons: [
                 L('الفراشة ودورة الحياة', 'science4-t1', '16% 55%', 'butterfly'),
                 L('النباتات وضوء الشمس', 'science4-t1', '66% 72%', 'sun'),
                 L('النيل والبيئة والطاقة', 'science4-t1', '78% 42%', 'nile'),
                 L('الحواس واستكشاف البيئة', 'science4-t1', '34% 34%', 'sun'),
                 L('التكيف وبقاء الكائنات الحية', 'science4-t1', '52% 82%', 'butterfly') ] } ],
          2: [ { unit: 'الفضاء والطاقة', lessons: [
                 L('القمر والفضاء', 'science4-t2', '76% 16%', 'moon'),
                 L('المغناطيس', 'science4-t2', '24% 62%', 'magnet'),
                 L('الدوائر الكهربائية والمصباح', 'science4-t2', '48% 70%', 'circuit'),
                 L('الحرارة والترمومتر', 'science4-t2', '72% 66%', 'heat'),
                 L('الطاقة المتجددة والشمس', 'science4-t2', '30% 24%', 'sun'),
                 L('الاحتكاك والحركة', 'science4-t2', '58% 44%', 'magnet') ] } ]
        } }
    ];
    /* ===== Every grade/subject in the Egyptian system =====
       Grade -> subject -> both terms -> units -> lessons, filled for
       all 12 grades / 96 subjects from the lesson banks below; the
       annual review and admin editor update them as curricula change. */
    const ZM_GRADES = [
      ['prim1', 'الصف الأول الابتدائي', ['أولى ابتدائي', 'اول ابتدائي', '1 ابتدائي']],
      ['prim2', 'الصف الثاني الابتدائي', ['تانية ابتدائي', 'تاني ابتدائي', '2 ابتدائي']],
      ['prim3', 'الصف الثالث الابتدائي', ['تالتة ابتدائي', 'تالت ابتدائي', '3 ابتدائي']],
      ['prim4', 'الصف الرابع الابتدائي', ['رابعة ابتدائي', 'رابع ابتدائي', '4 ابتدائي']],
      ['prim5', 'الصف الخامس الابتدائي', ['خامسة ابتدائي', 'خامس ابتدائي', '5 ابتدائي']],
      ['prim6', 'الصف السادس الابتدائي', ['ساتة ابتدائي', 'سادس ابتدائي', '6 ابتدائي']],
      ['prep1', 'الصف الأول الإعدادي', ['أولى إعدادي', 'اول اعدادي', '1 إعدادي']],
      ['prep2', 'الصف الثاني الإعدادي', ['تانية إعدادي', 'تاني اعدادي', '2 إعدادي']],
      ['prep3', 'الصف الثالث الإعدادي', ['تالتة إعدادي', 'تالت اعدادي', '3 إعدادي']],
      ['sec1', 'الصف الأول الثانوي', ['أولى ثانوي', 'اول ثانوي', '1 ثانوي']],
      ['sec2', 'الصف الثاني الثانوي', ['تانية ثانوي', 'تاني ثانوي', '2 ثانوي']],
      ['sec3', 'الصف الثالث الثانوي', ['تالتة ثانوي', 'تالت ثانوي', '3 ثانوي']]
    ];
    const ZM_SUBJECTS = {
      earlyPrim: [['اللغة العربية', 'book'], ['الرياضيات', 'ruler'], ['اللغة الإنجليزية', 'globe'], ['متعدد التخصصات', 'leaf'], ['التربية الدينية', 'book']],
      latePrim: [['اللغة العربية', 'book'], ['الرياضيات', 'ruler'], ['اللغة الإنجليزية', 'globe'], ['العلوم', 'flask'], ['الدراسات الاجتماعية', 'pyramid'], ['التربية الدينية', 'book'], ['تكنولوجيا المعلومات', 'chip'], ['المهارات المهنية', 'people']],
      prep: [['اللغة العربية', 'book'], ['الرياضيات', 'ruler'], ['اللغة الإنجليزية', 'globe'], ['العلوم', 'flask'], ['الدراسات الاجتماعية', 'pyramid'], ['التربية الدينية', 'book'], ['الحاسب الآلي', 'chip']],
      sec1: [['اللغة العربية', 'book'], ['اللغة الإنجليزية', 'globe'], ['الرياضيات', 'ruler'], ['الفيزياء', 'atom'], ['الكيمياء', 'flask'], ['الأحياء', 'leaf'], ['التاريخ', 'pyramid'], ['الجغرافيا', 'globe'], ['الفلسفة والمنطق', 'columns'], ['اللغة الثانية', 'globe'], ['التربية الدينية', 'book']],
      sec2: [['اللغة العربية', 'book'], ['اللغة الإنجليزية', 'globe'], ['الرياضيات', 'ruler'], ['الفيزياء', 'atom'], ['الكيمياء', 'flask'], ['الأحياء', 'leaf'], ['التاريخ', 'pyramid'], ['الجغرافيا', 'globe'], ['علم النفس والاجتماع', 'brain'], ['الفلسفة والمنطق', 'columns'], ['اللغة الثانية', 'globe'], ['التربية الدينية', 'book']],
      sec3: [['اللغة العربية', 'book'], ['اللغة الإنجليزية', 'globe'], ['الفيزياء', 'atom'], ['الكيمياء', 'flask'], ['الأحياء', 'leaf'], ['الجيولوجيا وعلوم البيئة', 'tree'], ['الرياضيات', 'ruler'], ['التاريخ', 'pyramid'], ['الجغرافيا', 'globe'], ['الفلسفة والمنطق', 'columns'], ['علم النفس والاجتماع', 'brain'], ['اللغة الثانية', 'globe'], ['التربية الدينية', 'book']]
    };

    /* Rich lesson banks for every subject family. Each term lists two
       units of lesson themes from the Egyptian curriculum; the grade
       offset below selects a progressing six-lesson slice, so adjacent
       grades do not repeat the same daily sequence. The annual review
       (and the admin editor) replaces these themes when the ministry
       curriculum changes. */
    const ZM_FAMILY = {
      'اللغة العربية': 'arabic', 'الرياضيات': 'math', 'اللغة الإنجليزية': 'english',
      'التربية الدينية': 'religion', 'متعدد التخصصات': 'multi', 'العلوم': 'science',
      'الدراسات الاجتماعية': 'social', 'تكنولوجيا المعلومات': 'ict',
      'الحاسب الآلي': 'ict', 'المهارات المهنية': 'vocational', 'الفيزياء': 'physics',
      'الكيمياء': 'chemistry', 'الأحياء': 'biology', 'التاريخ': 'history',
      'الجغرافيا': 'geography', 'اللغة الثانية': 'secondlang',
      'الجيولوجيا وعلوم البيئة': 'geology', 'الفلسفة والمنطق': 'philosophy',
      'علم النفس والاجتماع': 'psychology'
    };
    const ZM_BANKS = {
      arabic: { u: [['القراءة والفهم', 'النحو وبناء الجملة'], ['الأدب والبلاغة', 'الكتابة والتعبير']],
        1: ['الحروف والأصوات والكلمات', 'القراءة الجهرية والفهم', 'الاسم والفعل والحرف', 'المبتدأ والخبر', 'الفاعل والمفعول به', 'النصوص الشعرية والصور الجمالية', 'القصة وعناصرها', 'الضمائر وأسماء الإشارة', 'المثنى والجمع', 'علامات الترقيم', 'الخط العربي وجماله', 'مهارات الاستماع والتحدث'],
        2: ['الأدب العربي عبر العصور', 'البلاغة والتشبيه والاستعارة', 'النعت والحال والتمييز', 'كان وأخواتها وإن وأخواتها', 'الممنوع من الصرف', 'القراءة النقدية للنص', 'كتابة المقال والرسالة', 'الهمزات والألف اللينة', 'المصادر والمشتقات', 'أسلوب الشرط والاستثناء', 'الشعر الحر والمسرحية', 'مشروع بحثي لغوي'] },
      math: { u: [['الأعداد والعمليات', 'الهندسة والقياس'], ['الجبر والدوال', 'الإحصاء والاحتمال']],
        1: ['الأعداد وقيمتها المكانية', 'الجمع والطرح وتطبيقاتهما', 'الضرب والقسمة', 'الكسور والأعداد العشرية', 'النسبة والتناسب', 'المحيط والمساحة', 'الزوايا والمثلثات', 'المعادلات والمتباينات', 'الدوال والتمثيل البياني', 'التطابق والتشابه', 'المتتابعات والأنماط', 'حل المشكلات الرياضية'],
        2: ['الأعداد النسبية والعمليات عليها', 'الجذور والأسس', 'المعادلات التربيعية', 'الدوال الخطية والتربيعية', 'حساب المثلثات', 'الدائرة وخواصها', 'الحجوم ومساحات السطوح', 'الإحصاء والتمثيل بالرسوم', 'الاحتمالات والأحداث', 'المصفوفات والمحددات', 'التفاضل ومعدل التغير', 'التكامل وتطبيقاته'] },
      english: { u: [['Listening and Speaking', 'Reading and Vocabulary'], ['Grammar in Use', 'Writing and Culture']],
        1: ['Greetings and introducing yourself', 'Family, home and daily routines', 'School life and subjects', 'Reading a short story', 'Present simple and continuous', 'Past simple storytelling', 'Food, health and shopping', 'Places in town and directions', 'Vocabulary in context', 'Listening for main ideas', 'Writing a paragraph', 'Speaking with confidence'],
        2: ['Future plans and ambitions', 'Environment and saving the planet', 'Technology in our lives', 'Comparatives and superlatives', 'Passive voice in reports', 'Conditionals and advice', 'Literature and characters', 'Travel and cultures', 'Formal and informal emails', 'Debate and opinion writing', 'Revision of tenses', 'Exam skills and inference'] },
      religion: { u: [['العقيدة والعبادة', 'السيرة والقيم'], ['الأخلاق والمجتمع', 'القرآن والتدبر']],
        1: ['الإيمان بالله وأركان الإسلام', 'الطهارة والوضوء والصلاة', 'تلاوة القرآن وتدبر آياته', 'سيرة النبي في مكة', 'الصدق والأمانة', 'بر الوالدين وصلة الرحم', 'الصوم وأحكامه', 'الزكاة والتكافل', 'أخلاق المسلم مع جاره', 'قصص الأنبياء والعبر', 'الدعاء والذكر', 'حب الوطن وخدمة المجتمع'],
        2: ['الحج ومناسكه', 'السيرة في المدينة وبناء الدولة', 'العدل والرحمة في الإسلام', 'الأسرة وحقوق أفرادها', 'العمل وإتقانه', 'البيئة وحفظ النعم', 'التسامح والتعايش', 'المعاملات المالية الحلال', 'الشباب وبناء الشخصية', 'القرآن منهج حياة', 'القدوة الحسنة', 'خدمة الناس وقضاء حوائجهم'] },
      multi: { u: [['اكتشف نفسك والعالم', 'الحواس والطبيعة'], ['مجتمعي وبيئتي', 'الصحة والمهارات']],
        1: ['جسمي وحواسي الخمس', 'الألوان والأشكال حولي', 'العد والتصنيف والمقارنة', 'الفصول الأربعة والطقس', 'النباتات والحيوانات', 'الماء ودورة حياته', 'أسرتي ومدرستي', 'المهن في مجتمعي', 'الغذاء الصحي', 'النظافة والعناية بالجسم', 'اللعب والتعاون', 'الأمان في الطريق'],
        2: ['بيئتي والنيل', 'إعادة التدوير وحماية الأرض', 'وسائل النقل والاتصال', 'الخرائط والاتجاهات', 'الطاقة والشمس', 'الزراعة والغذاء', 'المجتمع والعادات', 'الوقت والتنظيم', 'المشاعر والتعبير عنها', 'حل المشكلات مع الأصدقاء', 'التكنولوجيا من حولنا', 'مشروعي الصغير'] },
      science: { u: [['الكائنات الحية والبيئة', 'المادة والطاقة'], ['الأرض والفضاء', 'القوى والحركة']],
        1: ['الخلية ووحدة الحياة', 'النبات والبناء الضوئي', 'أجهزة جسم الإنسان', 'المادة وحالاتها', 'المخاليط والمحاليل', 'الحرارة وانتقالها', 'الضوء والانعكاس والانكسار', 'الصوت والموجات', 'المغناطيس والكهرباء', 'القوى والحركة', 'الطاقة وتحولاتها', 'البيئة والتوازن الطبيعي'],
        2: ['الأرض وطبقاتها', 'المجموعة الشمسية والفضاء', 'الطقس والمناخ', 'التيار الكهربي والدوائر', 'الآلات البسيطة والشغل', 'التفاعلات الكيميائية', 'الوراثة والصفات', 'التكيف والانتخاب الطبيعي', 'الموارد الطبيعية وترشيدها', 'التلوث وحماية البيئة', 'التكنولوجيا والاختراعات', 'منهج البحث العلمي'] },
      social: { u: [['مصر والحضارة', 'الجغرافيا والبيئة'], ['المجتمع والمواطنة', 'الاقتصاد والتنمية']],
        1: ['موقع مصر وأهميته', 'نهر النيل وشريان الحياة', 'الحضارة المصرية القديمة', 'الفراعنة وبناء الأهرامات', 'المناخ والبيئات المصرية', 'السكان والمدن والقرى', 'الزراعة والصناعة في مصر', 'السياحة والآثار', 'العصور الإسلامية في مصر', 'الخرائط والاتجاهات', 'الموارد الطبيعية', 'البيئة وحمايتها'],
        2: ['مصر الحديثة وبناء الدولة', 'قناة السويس والتجارة العالمية', 'الثورات المصرية والاستقلال', 'المواطنة والحقوق والواجبات', 'المحافظات والتنمية المحلية', 'الوطن العربي ووحدته', 'القارة الإفريقية وعلاقات مصر', 'الاقتصاد والمشروعات القومية', 'السكان والتنمية المستدامة', 'العلاقات الدولية والسلام', 'التراث الثقافي المصري', 'مستقبل مصر والشباب'] },
      ict: { u: [['الحاسوب والملفات', 'الإنترنت والأمان'], ['البرمجة والذكاء الاصطناعي', 'البيانات والمشروعات']],
        1: ['مكونات الحاسوب ووظائفها', 'نظام التشغيل والملفات والمجلدات', 'معالج النصوص وتنسيق المستندات', 'العروض التقديمية', 'الجداول الإلكترونية والحسابات', 'الإنترنت ومحركات البحث', 'البريد الإلكتروني والتواصل', 'الأمان الرقمي وكلمات المرور', 'الصور والوسائط المتعددة', 'الشبكات وأنواعها', 'المواطنة الرقمية', 'مشروع تقني صغير'],
        2: ['أساسيات البرمجة والخوارزميات', 'المتغيرات والحلقات والشروط', 'تصميم صفحات الويب', 'قواعد البيانات والاستعلام', 'الذكاء الاصطناعي وتطبيقاته', 'الروبوتات والتحكم', 'الأمن السيبراني والحماية', 'الحوسبة السحابية', 'تحليل البيانات والرسوم', 'تطبيقات الهاتف', 'التجارة الإلكترونية', 'مشروع برمجي متكامل'] },
      vocational: { u: [['مهارات الحياة والعمل', 'الحرف والصناعات'], ['ريادة الأعمال', 'الجودة والسلامة']],
        1: ['النجارة والأدوات الخشبية', 'الخياطة والتفصيل', 'إعداد غذاء صحي', 'الزراعة المنزلية والعناية بالنبات', 'الرسم والأشغال اليدوية', 'إدارة المنزل والميزانية', 'السلامة في الورشة', 'العمل الجماعي وتقسيم المهام', 'إعادة تدوير الخامات', 'العناية بالملابس', 'مهارات التواصل مع العميل', 'منتج يدوي من صنعك'],
        2: ['الفخار والخزف', 'النسيج والسجاد اليدوي', 'تغليف المنتجات وتسويقها', 'فكرة مشروع صغير', 'دراسة السوق والمنافسين', 'حساب التكلفة والربح', 'الادخار والاستثمار البسيط', 'جودة المنتج ورضا العميل', 'التسويق الإلكتروني', 'إدارة الوقت في العمل', 'المهن المستقبلية', 'معرض منتجاتي'] },
      physics: { u: [['الميكانيكا والحركة', 'الموجات والضوء'], ['الكهرباء والمغناطيسية', 'الفيزياء الحديثة']],
        1: ['القياس والوحدات الفيزيائية', 'الحركة والسرعة والعجلة', 'قوانين نيوتن والقوى', 'الشغل والطاقة والقدرة', 'كمية الحركة والتصادم', 'الحركة الدائرية والجاذبية', 'الاهتزازات والموجات', 'الصوت وخصائصه', 'الضوء والانعكاس والانكسار', 'العدسات والمرايا', 'الحرارة والتمدد', 'الموائع والضغط'],
        2: ['الشحنة الكهربية والمجال', 'التيار الكهربي وقانون أوم', 'الدوائر الكهربية والمقاومات', 'المغناطيسية والحث الكهرومغناطيسي', 'المولد والمحرك الكهربي', 'الموجات الكهرومغناطيسية', 'الفيزياء الذرية والإشعاع', 'الليزر وتطبيقاته', 'الإلكترونيات وأشباه الموصلات', 'الطاقة المتجددة', 'النسبية والكون', 'تطبيقات فيزيائية حديثة'] },
      chemistry: { u: [['المادة والتركيب الذري', 'الروابط والتفاعلات'], ['الكيمياء العضوية', 'الكيمياء والصناعة']],
        1: ['المادة وخواصها وحالاتها', 'الذرة والجسيمات دون الذرية', 'الجدول الدوري وتصنيف العناصر', 'الروابط الكيميائية', 'المعادلات الكيميائية ووزنها', 'الأحماض والقواعد والأملاح', 'المحاليل والتركيز', 'الأكسدة والاختزال', 'الغازات وقوانينها', 'الطاقة في التفاعلات', 'سرعة التفاعل والاتزان', 'الكيمياء في حياتنا'],
        2: ['الهيدروكربونات والبترول', 'الكحولات والأحماض العضوية', 'الإسترات والدهون والصابون', 'البوليمرات والبلاستيك', 'الكيمياء الكهربية والخلايا', 'التحليل الكيميائي', 'العناصر الانتقالية ومركباتها', 'الأسمدة والصناعات الكيميائية', 'الأدوية والكيمياء الحيوية', 'التلوث الكيميائي ومعالجته', 'النانو تكنولوجي', 'مشروع كيميائي آمن'] },
      biology: { u: [['الخلية والكائنات الحية', 'النبات والبيئة'], ['جسم الإنسان', 'الوراثة والتطور']],
        1: ['الخلية وتركيبها ووظائفها', 'البناء الضوئي والتنفس الخلوي', 'أنسجة النبات وأعضاؤه', 'التكاثر في النبات', 'تصنيف الكائنات الحية', 'البكتيريا والفيروسات', 'النظم البيئية والسلاسل الغذائية', 'التكيف في البيئات المختلفة', 'الإنسان والبيئة', 'المناعة والدفاع عن الجسم', 'التغذية الصحية', 'التنوع الحيوي وحمايته'],
        2: ['الجهاز الهضمي والامتصاص', 'القلب والدورة الدموية', 'الجهاز التنفسي وتبادل الغازات', 'الجهاز العصبي والحواس', 'الهرمونات والغدد الصماء', 'الجهاز الهيكلي والعضلي', 'الحمض النووي والجينات', 'الوراثة وقوانين مندل', 'الطفرات والهندسة الوراثية', 'التطور والانتخاب الطبيعي', 'الأمراض والوقاية منها', 'التقنية الحيوية وتطبيقاتها'] },
      history: { u: [['حضارات العالم القديم', 'مصر عبر العصور'], ['مصر الحديثة', 'العالم المعاصر']],
        1: ['الحضارة المصرية القديمة', 'العراق القديم وحضارة بلاد الرافدين', 'حضارة اليونان والرومان', 'مصر في العصر اليوناني والروماني', 'ظهور الإسلام وبناء الدولة', 'مصر الإسلامية والعصور الوسطى', 'الحروب الصليبية والمماليك', 'العصر العثماني في مصر', 'الحملة الفرنسية على مصر', 'محمد علي وبناء مصر الحديثة', 'الحركة الوطنية والاستقلال', 'ثورة يوليو وبناء الجمهورية'],
        2: ['حرب أكتوبر واسترداد الأرض', 'قناة السويس عبر التاريخ', 'الحربان العالميتان وأثرهما', 'المنظمات الدولية والأمم المتحدة', 'حركات التحرر في إفريقيا وآسيا', 'الصراع العربي الإسرائيلي', 'العولمة والثورة الرقمية', 'مصر والعلاقات الدولية', 'التراث والهوية الوطنية', 'شخصيات صنعت التاريخ', 'قراءة المصادر التاريخية', 'مستقبل مصر في عالم متغير'] },
      geography: { u: [['الأرض والخرائط', 'المناخ والبيئة'], ['السكان والعمران', 'الاقتصاد والموارد']],
        1: ['شكل الأرض وحركتها', 'الخرائط ومقياس الرسم', 'القارات والمحيطات', 'التضاريس والجبال والسهول', 'الأنهار والبحيرات', 'المناخ وعناصره', 'الأقاليم المناخية والنباتية', 'مصر: الموقع والحدود', 'نهر النيل والدلتا', 'الصحاري والواحات', 'الموارد الطبيعية', 'الكوارث الطبيعية والتعامل معها'],
        2: ['السكان وتوزيعهم ونموهم', 'المدن والريف والعمران', 'الزراعة والأمن الغذائي', 'الصناعة والتعدين', 'التجارة والنقل والموانئ', 'السياحة والتنمية', 'الطاقة ومصادرها', 'المياه والصراعات حولها', 'التغير المناخي وآثاره', 'الوطن العربي جغرافيًا', 'إفريقيا: الموارد والتحديات', 'التنمية المستدامة'] },
      secondlang: { u: [['التحية والتعارف', 'الحياة اليومية'], ['الثقافة والسفر', 'التعبير والتواصل']],
        1: ['التحيات وتقديم النفس', 'العائلة والأصدقاء', 'المدرسة والمواد الدراسية', 'الألوان والأرقام والأيام', 'الطعام والتسوق', 'البيت والمدينة', 'الهوايات والرياضة', 'الطقس والفصول', 'المهن والأحلام', 'قراءة قصص قصيرة', 'كتابة رسالة بسيطة', 'محادثة في المقهى'],
        2: ['السفر والمواصلات', 'الثقافة والفن الأوروبي', 'المسرح والموسيقى', 'البيئة وحماية الطبيعة', 'التكنولوجيا والتواصل', 'الصحة والرياضة', 'التاريخ والمدن الشهيرة', 'العمل والمستقبل المهني', 'التعبير عن الرأي', 'الأدب والشعر', 'مشروع ثقافي مقارن', 'الاستعداد للامتحان'] },
      geology: { u: [['الأرض والصخور', 'المعادن والبلورات'], ['البيئة والموارد', 'المخاطر الطبيعية']],
        1: ['تركيب الأرض وطبقاتها', 'الصخور النارية والرسوبية والمتحولة', 'المعادن وخواصها', 'البلورات والأحجار الكريمة', 'الحفريات وسجل الحياة', 'البراكين والزلازل', 'الصفائح التكتونية وحركة القارات', 'التجوية والتعرية', 'التربة وتكوينها', 'المياه الجوفية', 'الصحاري والكثبان الرملية', 'جيولوجيا مصر'],
        2: ['البترول والغاز الطبيعي', 'الخامات المعدنية والتعدين', 'الموارد المائية وإدارتها', 'البيئة والتوازن الطبيعي', 'التلوث وآثاره على الأرض', 'الطاقة المتجددة من الأرض', 'المخاطر الجيولوجية والوقاية', 'الاستشعار عن بعد والخرائط', 'المحميات الطبيعية في مصر', 'التنمية المستدامة للموارد', 'تغير المناخ والأرض', 'مهن الجيولوجيا المستقبلية'] },
      philosophy: { u: [['نشأة الفلسفة', 'المنطق والاستدلال'], ['الأخلاق والبيئة', 'التفكير والمستقبل']],
        1: ['سقراط والتساؤل الفلسفي', 'نشأة الفلسفة اليونانية', 'طبيعة التفكير الفلسفي', 'المنطق ودوائر الاستدلال', 'القضايا والقياس', 'المغالطات المنطقية', 'المعرفة ومصادرها', 'العقل والتجربة', 'الحرية والمسؤولية', 'العدالة والمجتمع', 'الجمال والفن', 'الفلسفة والحياة اليومية'],
        2: ['شجرة الحياة والأخلاق البيئية', 'الأخلاق البيوطبية', 'القرار الأخلاقي', 'المنطق الرياضي', 'الذكاء الاصطناعي والإنسان', 'الفلسفة والتكنولوجيا', 'الهوية والثقافة', 'حقوق الإنسان', 'السلام والتعايش', 'مستقبل الإنسان', 'النقد والتفكير المستقل', 'مشروع فلسفي'] },
      psychology: { u: [['علم النفس والشخصية', 'التعلم والذاكرة'], ['علم الاجتماع', 'التوافق والمجتمع']],
        1: ['العقل وعملياته المعرفية', 'الإدراك والانتباه', 'الذاكرة والنسيان', 'التعلم وجرس بافلوف', 'الذكاء والقدرات', 'الانفعالات والدافعية', 'الشخصية ونموها', 'الصحة النفسية', 'الإنسان والمجتمع', 'الجماعات والتفاعل الاجتماعي', 'التنشئة الاجتماعية', 'التوافق النفسي والاجتماعي'],
        2: ['ابن خلدون ونشأة علم الاجتماع', 'المدينة والحياة الاجتماعية', 'العولمة والمجتمع', 'الثقافة والهوية', 'المشكلات الاجتماعية', 'الأسرة والمجتمع', 'العمل والمهن', 'الإعلام وتأثيره', 'الشباب وبناء الذات', 'القيادة واتخاذ القرار', 'البحث الاجتماعي', 'مستقبل المجتمع المصري'] }
    };
    const ZM_FOCUS = ['24% 28%', '72% 24%', '50% 46%', '26% 68%', '76% 66%', '50% 84%'];
    const zmGradeIndex = g => Math.max(0, ZM_GRADES.findIndex(x => x[0] === g));
    const zmBuildEntry = (grade, subject, art) => {
      const family = ZM_FAMILY[subject] || 'science';
      const bank = ZM_BANKS[family];
      const start = (zmGradeIndex(grade) * 2) % 12;
      const terms = {};
      for (const term of [1, 2]) {
        const picked = Array.from({ length: 6 }, (_, i) => bank[term][(start + i) % 12]);
        terms[term] = [0, 1].map(u => ({ unit: bank.u[term - 1][u],
          lessons: picked.slice(u * 3, u * 3 + 3).map((title, i) =>
            L(title, family + '-t' + term, ZM_FOCUS[u * 3 + i], art)) }));
      }
      return { id: grade + '-' + subject, grade, page: '', subject, family, terms };
    };
    const zmStageOf = g => g.startsWith('prim') ? (['prim1', 'prim2', 'prim3'].includes(g) ? 'earlyPrim' : 'latePrim')
      : g.startsWith('prep') ? 'prep' : g;
    const zmGradeName = g => (ZM_GRADES.find(x => x[0] === g) || [])[1] || '';
    /* Build the full table; detailed entries above win over bank entries. */
    const zmDetailed = new Map(ZM_CURRICULUM.map(e => [e.grade + '|' + e.subject, e]));
    const ZM_TABLE = [];
    for (const [grade] of ZM_GRADES) {
      for (const [subject, art] of ZM_SUBJECTS[zmStageOf(grade)]) {
        const hit = zmDetailed.get(grade + '|' + subject);
        ZM_TABLE.push(hit || zmBuildEntry(grade, subject, art));
      }
    }
    let zmCurrOverride = null;
    const zmTerm = () => {
      const o = zmCurrOverride && Number(zmCurrOverride.term);
      if (o === 1 || o === 2) return o;
      const m = new Date().getMonth() + 1;
      return (m >= 9 || m <= 1) ? 1 : 2;
    };
    /* Admin override shape (existing setting): {term, units:{entryId:
       {1:[[lessonTitle, artKey],...]}}} — lesson-level rows; the old
       unit rows keep working because a row is just a lesson now. */
    const zmLessons = entry => {
      const o = zmCurrOverride && zmCurrOverride.units && zmCurrOverride.units[entry.id];
      const rows = o && (o[zmTerm()] || o[String(zmTerm())]);
      if (Array.isArray(rows) && rows.length) {
        return rows.map(r => Array.isArray(r)
          ? { unit: 'من تعديل الأدمن', lesson: L(r[0], r[2] || null, r[3] || '50% 50%', r[1]) }
          : { unit: 'من تعديل الأدمن', lesson: L(String(r), null) });
      }
      const out = [];
      for (const u of (entry.terms[zmTerm()] || entry.terms[1] || []))
        for (const lesson of u.lessons) out.push({ unit: u.unit, lesson });
      return out.length ? out : [{ unit: '', lesson: L('درس النهاردة', null) }];
    };
    const zmDayLesson = entry => {
      const list = zmLessons(entry);
      const now = new Date();
      const day = Math.floor((now - new Date(now.getFullYear(), 0, 0)) / 864e5);
      return list[day % list.length];
    };
    /* Rich images load on demand only (one compressed file per image),
       so the phone never pays for images it is not showing. */
    const zmImgCache = {};
    const zmLoadImg = key => {
      if (!key) return Promise.resolve(null);
      if (window.ZM_CURR_IMG && window.ZM_CURR_IMG[key]) return Promise.resolve(window.ZM_CURR_IMG[key]);
      if (zmImgCache[key]) return zmImgCache[key];
      zmImgCache[key] = new Promise(resolve => {
        const s = document.createElement('script');
        s.src = 'assets/curr/img-' + key + '.js?v=20261231b';
        s.onload = () => resolve((window.ZM_CURR_IMG || {})[key] || null);
        s.onerror = () => resolve(null);
        document.head.appendChild(s);
      });
      return zmImgCache[key];
    };
    /* ===== User backgrounds (Ziad 2026-12-30) =====
       Why the picture "did not change": it only painted inside the
       student portal, and every lesson of a subject shared one image
       with a barely-visible position shift. Now: the background paints
       in student/teacher/parent/admin, each lesson visibly reframes
       (zoom into its focus point), and the user can pick his own
       background in the skins sheet: curriculum lesson (auto daily),
       ready-made backgrounds, his own photo (kept on his device only,
       never uploaded), or none. The choice is saved and stays until
       he changes it. */
    const ZM_BG_PRESETS = [
      ['philosophy-t1', 'سقراط والفلسفة', 'linear-gradient(135deg,#1a1408,#d9a441)'],
      ['science-t1', 'العلوم والطبيعة', 'linear-gradient(135deg,#06281c,#2dd4bf)'],
      ['arabic-t1', 'اللغة العربية', 'linear-gradient(135deg,#123524,#34d399)'],
      ['math-t1', 'الرياضيات', 'linear-gradient(135deg,#0b1e3a,#60a5fa)'],
      ['history-t1', 'التاريخ والحضارة', 'linear-gradient(135deg,#2a1a08,#f59e0b)'],
      ['geography-t1', 'الجغرافيا والأرض', 'linear-gradient(135deg,#082f2e,#22d3ee)'],
      ['ict-t1', 'التكنولوجيا', 'linear-gradient(135deg,#160a33,#a78bfa)'],
      ['psychology-t1', 'علم النفس', 'linear-gradient(135deg,#2a0a2e,#ec4899)'],
      ['role-parent', 'ولي الأمر ومتابعة ابنه', 'linear-gradient(135deg,#1a1408,#f59e0b)'],
      ['role-admin', 'قيادة المنصة', 'linear-gradient(135deg,#050505,#d9a441)']
    ];
    const zmBgPref = () => {
      try { const v = JSON.parse(zmStore.get('zm-academy-bg') || 'null');
        return (v && typeof v === 'object' && v.mode) ? v : { mode: 'curr' }; }
      catch (_) { return { mode: 'curr' }; }
    };
    const zmBgSave = v => zmStore.set('zm-academy-bg', JSON.stringify(v));
    let zmCurrLayer = null, zmCurrChip = null, zmCurrEntry = null, zmPaintSeq = 0;
    const zmEnsureLayer = () => {
      if (!zmCurrLayer) {
        zmCurrLayer = document.createElement('div');
        zmCurrLayer.className = 'zm-curr-bg';
        zmCurrLayer.setAttribute('aria-hidden', 'true');
        document.body.prepend(zmCurrLayer);
        zmCurrChip = document.createElement('div');
        zmCurrChip.className = 'zm-curr-chip';
        document.body.appendChild(zmCurrChip);
      }
      return zmCurrLayer;
    };
    const zmShowPhoto = (src, pos, zoom) => {
      const layer = zmEnsureLayer();
      layer.innerHTML = '<div class="zm-curr-img"></div>';
      const img = layer.firstChild;
      img.style.backgroundImage = 'url("' + src + '")';
      img.style.backgroundPosition = pos || '50% 50%';
      img.style.transformOrigin = pos || '50% 50%';
      img.style.transform = 'scale(' + (zoom || 1.08) + ')';
      layer.classList.add('zm-curr-has-photo');
    };
    function zmPaintCurriculum(entry, pinned) {
      if (!entry) return;
      zmCurrEntry = entry;
      const seq = ++zmPaintSeq;
      const picked = pinned || zmDayLesson(entry);
      const { unit, lesson } = picked;
      const idx = Math.max(0, zmLessons(entry).findIndex(x => x.lesson.t === lesson.t));
      const layer = zmEnsureLayer();
      const svg = '<svg viewBox="0 0 100 100" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">' +
        (ZM_ART[lesson.art] || ZM_ART.question) + '</svg>';
      layer.innerHTML = svg + svg + svg;
      layer.classList.remove('zm-curr-has-photo');
      layer.dataset.lesson = lesson.t;
      layer.dataset.unit = unit;
      layer.dataset.entry = entry.id;
      zmCurrChip.innerHTML = '<span>صورة درس النهاردة من منهجك: <b></b></span>' +
        '<button type="button" aria-label="إخفاء">×</button>';
      zmCurrChip.querySelector('b').textContent = lesson.t + ' · ' + unit + ' · ' +
        entry.subject + ' — ' + zmGradeName(entry.grade) + ' · الترم ' + (zmTerm() === 1 ? 'الأول' : 'الثاني');
      zmCurrChip.querySelector('button').addEventListener('click', () => { zmCurrChip.hidden = true; });
      zmCurrChip.hidden = false;
      document.documentElement.dataset.zmCurriculum = entry.id;
      /* Each lesson visibly reframes the rich image: zoom grows with
         the lesson and the focus point moves, so switching lesson,
         subject, term or grade is obvious, not a silent shift. */
      const zoom = 1.08 + (idx % 6) * 0.09;
      zmLoadImg(lesson.img).then(src => {
        if (!src || seq !== zmPaintSeq) return;
        zmShowPhoto(src, lesson.pos, zoom);
      });
    }

    /* ===== Role backgrounds (Ziad 2026-12-31) =====
       Every portal background fits its owner: the teacher gets his
       own subject(s) (philosophy+psychology combined, maths, science,
       Arabic, English...), the parent feels like a parent following
       his child, and the admin gets the grand leadership hall. The
       student keeps his curriculum lesson. The user can still pick
       any background himself in the skins sheet. */
    const zmRole = page === 'teacher.html' ? 'teacher'
      : page === 'parent.html' ? 'parent'
      : page === 'admin.html' ? 'admin'
      : page === 'student.html' ? 'student' : '';
    const zmNorm = t => String(t || '').replace(/[إأآ]/g, 'ا').replace(/ة/g, 'ه')
      .replace(/ى/g, 'ي').replace(/ال(?=[\u0621-\u064A])/g, '').replace(/\s+/g, ' ').trim();
    const ZM_SUBJECT_KEYS = [
      ['philosophy', /فلسف|منطق/], ['psychology', /علم نفس|اجتماع/],
      ['math', /رياض/], ['science', /علوم|علمي/], ['arabic', /عربي/],
      ['english', /انجليز|إنجليز/], ['physics', /فيزياء/], ['chemistry', /كيمياء/],
      ['biology', /احياء|أحياء/], ['history', /تاريخ/], ['geography', /جغرافيا/],
      ['religion', /دين|اسلامي|إسلامي/], ['ict', /حاسب|تكنولوجيا|كمبيوتر/],
      ['social', /دراسات/], ['geology', /جيولوجيا/], ['vocational', /مهارات|مهني/],
      ['multi', /متعدد/], ['secondlang', /لغه ثانيه|فرنس|المان|ايطال|اسبان/]
    ];
    const zmFamilyOf = subject => {
      const hit = ZM_SUBJECT_KEYS.find(([, re]) => re.test(subject || ''));
      return hit ? hit[0] : (ZM_FAMILY[subject] || null);
    };
    const zmEntryFor = (gradeText, subjectText) => {
      const family = zmFamilyOf(subjectText);
      if (!family) return null;
      const grade = zmGradeFromText(gradeText);
      return ZM_TABLE.find(e => e.grade === grade && (e.family === family ||
          zmFamilyOf(e.subject) === family)) ||
        ZM_TABLE.find(e => e.family === family || zmFamilyOf(e.subject) === family) || null;
    };
    /* Teacher assignments live in the portal selects; read every
       grade/subject pair without changing what he sees. */
    let zmTeacherCache = { key: '', at: 0, entries: [] };
    const zmTeacherEntries = () => {
      const gradeSel = document.getElementById('grade');
      const subjSel = document.getElementById('subject');
      const portal = document.getElementById('portal');
      if (!gradeSel || !subjSel || !portal || portal.classList.contains('hidden')) return [];
      /* Cache: reading every assignment rewrites the subject select,
         which would retrigger the mutation observer forever. */
      const cacheKey = [...gradeSel.options].map(o => o.value).join('|') + '#' +
        [...subjSel.options].map(o => o.textContent).join('|');
      if (cacheKey === zmTeacherCache.key && Date.now() - zmTeacherCache.at < 60000)
        return zmTeacherCache.entries;
      const grades = [...new Set([...gradeSel.options].map(o => o.value || o.textContent))].filter(Boolean);
      const pairs = [];
      const keepGrade = gradeSel.value;
      for (const g of grades) {
        if (gradeSel.value !== g && typeof window.fillSubjects === 'function') {
          gradeSel.value = g; window.fillSubjects();
        }
        for (const o of subjSel.options) {
          const subject = (o.textContent || o.value || '').trim();
          if (subject) pairs.push([g, subject]);
        }
      }
      if (gradeSel.value !== keepGrade && typeof window.fillSubjects === 'function') {
        gradeSel.value = keepGrade; window.fillSubjects();
      }
      const seen = new Set(); const out = [];
      for (const [g, subject] of pairs) {
        const entry = zmEntryFor(g, subject);
        if (entry && !seen.has(entry.id)) { seen.add(entry.id); out.push(entry); }
      }
      zmTeacherCache = { key: cacheKey, at: Date.now(), entries: out };
      return out;
    };
    const zmChildGrade = () => {
      const list = document.getElementById('childrenList');
      const details = document.getElementById('childDetails');
      return zmGradeFromText(list && list.textContent) ||
        zmGradeFromText(details && details.textContent);
    };
    const zmChip = (label, bold) => {
      zmEnsureLayer();
      zmCurrChip.innerHTML = '<span></span><button type="button" aria-label="إخفاء">×</button>';
      const span = zmCurrChip.querySelector('span');
      span.textContent = label + ' ';
      const b = document.createElement('b'); b.textContent = bold; span.appendChild(b);
      zmCurrChip.querySelector('button').addEventListener('click', () => { zmCurrChip.hidden = true; });
      zmCurrChip.hidden = false;
    };
    /* Two rich images side by side (teacher with two subjects, or
       parent + his child's lesson), each framed on its lesson. */
    const zmShowSplit = (a, b) => {
      const layer = zmEnsureLayer();
      layer.innerHTML = '<div class="zm-curr-img zm-curr-half zm-curr-half-a"></div>' +
        '<div class="zm-curr-img zm-curr-half zm-curr-half-b"></div>';
      const [ia, ib] = layer.children;
      ia.style.backgroundImage = 'url("' + a.src + '")';
      ia.style.backgroundPosition = a.pos || '50% 50%';
      ib.style.backgroundImage = 'url("' + b.src + '")';
      ib.style.backgroundPosition = b.pos || '50% 50%';
      layer.classList.add('zm-curr-has-photo');
    };
    const zmPaintTeacher = () => {
      const entries = zmTeacherEntries();
      if (!entries.length) { zmPaintCurriculum(zmDetectEntry()); return; }
      const day = zmDayIndex();
      const first = entries[day % entries.length];
      const second = entries.length > 1 ? entries[(day + 1) % entries.length] : null;
      zmCurrEntry = first;
      const seq = ++zmPaintSeq;
      const picked = zmDayLesson(first);
      document.documentElement.dataset.zmCurriculum = first.id;
      document.documentElement.dataset.zmRoleBackground = 'teacher:' +
        entries.map(e => e.subject).join('+');
      zmChip(entries.length > 1 ? 'خلفية موادك النهاردة:' : 'خلفية مادتك النهاردة:',
        entries.map(e => e.subject).join(' و') + ' · درس ' + picked.lesson.t +
        ' — ' + zmGradeName(first.grade) + ' · الترم ' + (zmTerm() === 1 ? 'الأول' : 'الثاني'));
      const layer = zmEnsureLayer();
      layer.dataset.entry = first.id; layer.dataset.lesson = picked.lesson.t;
      if (!second) {
        zmLoadImg(picked.lesson.img).then(src => {
          if (src && seq === zmPaintSeq) zmShowPhoto(src, picked.lesson.pos, 1.18);
        });
        return;
      }
      const picked2 = zmDayLesson(second);
      Promise.all([zmLoadImg(picked.lesson.img), zmLoadImg(picked2.lesson.img)])
        .then(([sa, sb]) => {
          if (seq !== zmPaintSeq) return;
          if (sa && sb) zmShowSplit({ src: sa, pos: picked.lesson.pos },
            { src: sb, pos: picked2.lesson.pos });
          else if (sa) zmShowPhoto(sa, picked.lesson.pos, 1.18);
        });
    };
    const zmPaintParent = () => {
      const grade = zmChildGrade();
      const entry = grade ? zmEntryForGrade(grade) : null;
      const seq = ++zmPaintSeq;
      document.documentElement.dataset.zmRoleBackground = 'parent';
      if (entry) {
        zmCurrEntry = entry;
        const picked = zmDayLesson(entry);
        document.documentElement.dataset.zmCurriculum = entry.id;
        zmChip('متابعة ابنك النهاردة:', picked.lesson.t + ' · ' + entry.subject +
          ' — ' + zmGradeName(entry.grade) + ' · الترم ' + (zmTerm() === 1 ? 'الأول' : 'الثاني'));
        Promise.all([zmLoadImg('role-parent'), zmLoadImg(picked.lesson.img)])
          .then(([parent, lesson]) => {
            if (seq !== zmPaintSeq) return;
            if (parent && lesson) zmShowSplit({ src: parent, pos: '62% 50%' },
              { src: lesson, pos: picked.lesson.pos });
            else if (parent) zmShowPhoto(parent, '62% 50%', 1.05);
          });
      } else {
        zmChip('بوابة ولي الأمر:', 'متابعة ابنك وتقدمه أول بأول');
        zmLoadImg('role-parent').then(src => {
          if (src && seq === zmPaintSeq) zmShowPhoto(src, '62% 50%', 1.05);
        });
      }
    };
    const zmPaintAdmin = () => {
      const seq = ++zmPaintSeq;
      document.documentElement.dataset.zmRoleBackground = 'admin';
      zmChip('لوحة قيادة المنصة:', 'العظمة · إدارة ZM Academy');
      const spots = ['50% 42%', '38% 50%', '62% 50%', '50% 58%'];
      zmLoadImg('role-admin').then(src => {
        if (src && seq === zmPaintSeq)
          zmShowPhoto(src, spots[zmDayIndex() % spots.length], 1.08);
      });
    };
    const zmRoleSignature = () => {
      if (zmRole === 'teacher') return 't:' + zmTeacherEntries().map(e => e.id).join(',');
      if (zmRole === 'parent') return 'p:' + (zmChildGrade() || '');
      if (zmRole === 'admin') return 'a';
      const entry = zmDetectEntry();
      return 's:' + (entry ? entry.id : '');
    };
    const zmEntryForPage = () => ZM_TABLE.find(e => e.page && e.page === page) || null;
    const zmGradeFromText = text => {
      const t = text || '';
      const hit = ZM_GRADES.find(([, name, aliases]) => t.includes(name) || aliases.some(a => t.includes(a)));
      return hit ? hit[0] : null;
    };
    const zmDayIndex = () => {
      const now = new Date();
      return Math.floor((now - new Date(now.getFullYear(), 0, 0)) / 864e5);
    };
    const zmEntryForGrade = grade => {
      const rows = ZM_TABLE.filter(e => e.grade === grade);
      if (!rows.length) return null;
      /* Rotate the subject daily too, so the student cycles through
         every subject of his grade, each with its own lesson image. */
      return rows[zmDayIndex() % rows.length];
    };
    const zmDetectEntry = () => {
      const byPage = zmEntryForPage();
      if (byPage) return byPage;
      const info = document.getElementById('studentInfo');
      const line = document.getElementById('gradeRequestCurrent');
      const labelled = ((document.body && document.body.innerText) || '')
        .match(/الصف الدراسي:\s*([^\n]+)/);
      const grade = zmGradeFromText(info && info.textContent) ||
        zmGradeFromText(line && line.textContent) ||
        zmGradeFromText(labelled && labelled[1]) ||
        zmGradeFromText((document.body && document.body.innerText || '').slice(0, 4000));
      if (grade) return zmEntryForGrade(grade);
      /* Teacher/parent/admin (or before login): a different subject of
         the curriculum every day, so the background visibly changes. */
      return ZM_TABLE[zmDayIndex() % ZM_TABLE.length];
    };
    function zmPaintBackground() {
      const pref = zmBgPref();
      const seq = ++zmPaintSeq;
      if (pref.mode === 'none') {
        if (zmCurrLayer) zmCurrLayer.remove();
        if (zmCurrChip) zmCurrChip.remove();
        zmCurrLayer = zmCurrChip = null;
        document.documentElement.dataset.zmBackground = 'none';
        return;
      }
      if (pref.mode === 'preset' || pref.mode === 'custom') {
        zmEnsureLayer();
        if (zmCurrChip) zmCurrChip.hidden = true;
        document.documentElement.dataset.zmBackground = pref.mode;
        const apply = src => { if (src && seq === zmPaintSeq) zmShowPhoto(src, '50% 50%', 1.05); };
        if (pref.mode === 'custom') apply(zmStore.get('zm-academy-bg-custom'));
        else zmLoadImg(pref.key).then(apply);
        return;
      }
      document.documentElement.dataset.zmBackground = 'curr';
      if (pref.pin && pref.pin.id) {
        const entry = ZM_TABLE.find(e => e.id === pref.pin.id);
        if (entry) {
          if (pref.pin.term === 1 || pref.pin.term === 2)
            zmCurrOverride = { ...(zmCurrOverride || {}), term: pref.pin.term };
          const list = zmLessons(entry);
          const at = Math.min(Math.max(0, pref.pin.idx | 0), list.length - 1);
          zmPaintCurriculum(entry, list[at]);
          return;
        }
      }
      if (zmRole === 'teacher') { zmPaintTeacher(); return; }
      if (zmRole === 'parent') { zmPaintParent(); return; }
      if (zmRole === 'admin') { zmPaintAdmin(); return; }
      zmPaintCurriculum(zmDetectEntry());
    }
    function zmStartCurriculum() {
      if (!ZM_INSIDE.includes(page) && !zmEntryForPage() && page !== 'materials.html') return;
      zmPaintBackground();
      /* Grade/subject text arrives after login; repaint when the
         detected entry actually changes (auto curriculum mode only). */
      let lastSig = zmRoleSignature();
      let repainting = false;
      new MutationObserver(() => {
        if (repainting) return;
        const pref = zmBgPref();
        if (pref.mode !== 'curr' || pref.pin) return;
        const sig = zmRoleSignature();
        if (sig && sig !== lastSig) {
          lastSig = sig; repainting = true;
          try { zmPaintBackground(); } finally { repainting = false; }
        }
      }).observe(document.body, { childList: true, subtree: true, characterData: true });
    }
    zmStartCurriculum();
    /* Admin override (term + lesson lists) from the existing setting. */
    fetch('https://zm-academy-api.ziadmohsen4567.workers.dev/api/public/settings', { cache: 'no-store' })
      .then(r => r.ok ? r.json() : null)
      .then(d => {
        const c = d && d.settings && d.settings.theme && d.settings.theme.curriculum;
        if (c && typeof c === 'object') { zmCurrOverride = c; zmPaintBackground(); }
      }).catch(() => {});
    /* Daily rotation while the page stays open across midnight. */
    setInterval(zmPaintBackground, 3600e3);
    /* Exposed for the admin editor + checks; read-only summary. */
    const zmAllLessons = ZM_TABLE.flatMap(e => [1, 2].flatMap(t =>
      (e.terms[t] || []).flatMap(u => u.lessons.map(lesson => ({ entry: e, term: t, unit: u.unit, lesson })))));
    window.ZM_CURRICULUM_INFO = { meta: ZM_CURR_META, grades: ZM_GRADES.length,
      subjects: ZM_TABLE.length, lessons: zmAllLessons.length,
      richLessons: zmAllLessons.filter(x => x.lesson.img).length,
      richSubjects: ZM_TABLE.filter(e => [1, 2].every(t =>
        (e.terms[t] || []).some(u => u.lessons.some(x => x.img)))).length,
      table: ZM_TABLE, role: zmRole, teacherEntries: zmTeacherEntries, roleSignature: zmRoleSignature, paint: zmPaintCurriculum, paintBackground: zmPaintBackground, bgPref: zmBgPref };


    /* Background picker inside the skins sheet: curriculum lesson,
       ready-made backgrounds, the user's own photo, or none. */
    window.__zmBgMount = () => {
      const host = document.getElementById('zmBgPicker');
      if (!host) return;
      const pref = zmBgPref();
      const grades = ZM_GRADES.map(g => '<option value="' + g[0] + '">' + g[1] + '</option>').join('');
      host.innerHTML =
        '<h4 class="zm-bg-head">خلفية البوابة</h4>' +
        '<p class="zm-skin-note">اختار خلفيتك بنفسك، واختيارك بيتحفظ ويفضل ثابت لحد ما تغيّره.</p>' +
        '<div class="zm-bg-modes" role="group" aria-label="نوع الخلفية">' +
        '<button type="button" data-zm-bg-mode="curr">' +
        (zmRole === 'teacher' ? 'خلفية مادتي' : zmRole === 'parent' ? 'متابعة ابني'
          : zmRole === 'admin' ? 'قيادة المنصة' : 'صورة منهج الدرس') + '</button>' +
        '<button type="button" data-zm-bg-mode="none">من غير خلفية</button>' +
        '<label class="zm-bg-upload">صورتي أنا<input type="file" accept="image/*" hidden></label></div>' +
        '<div class="zm-bg-grid">' + ZM_BG_PRESETS.map(pr =>
          '<button type="button" class="zm-bg-option" data-zm-bg-preset="' + pr[0] + '">' +
          '<span class="zm-bg-swatch" style="background:' + pr[2] + '"></span><b>' + pr[1] + '</b></button>').join('') +
        '</div>' +
        '<div class="zm-bg-explore"><p class="zm-skin-note">صورة المنهج بتتغير مع كل درس وكل يوم. جرّب بنفسك: اختار الصف والمادة والترم والدرس وشوف الخلفية بتتغير فورًا.</p>' +
        '<div class="zm-bg-selects"><select id="zmBgGrade" aria-label="الصف">' + grades + '</select>' +
        '<select id="zmBgSubject" aria-label="المادة"></select>' +
        '<select id="zmBgTerm" aria-label="الترم"><option value="1">الترم الأول</option><option value="2">الترم الثاني</option></select>' +
        '<select id="zmBgLesson" aria-label="الدرس"></select></div>' +
        '<div class="zm-bg-actions"><button type="button" id="zmBgShowLesson">اعرض الدرس ده</button>' +
        '<button type="button" id="zmBgAuto">درس النهاردة تلقائي</button></div>' +
        '<p class="zm-skin-note" id="zmBgState" aria-live="polite"></p></div>';
      const state = host.querySelector('#zmBgState');
      const mark = () => {
        const cur = zmBgPref();
        host.querySelectorAll('[data-zm-bg-mode]').forEach(b =>
          b.classList.toggle('is-active', b.dataset.zmBgMode === cur.mode && !(cur.mode === 'curr' && cur.pin)));
        host.querySelectorAll('[data-zm-bg-preset]').forEach(b =>
          b.classList.toggle('is-active', cur.mode === 'preset' && b.dataset.zmBgPreset === cur.key));
      };
      const gradeSel = host.querySelector('#zmBgGrade');
      const subjSel = host.querySelector('#zmBgSubject');
      const termSel = host.querySelector('#zmBgTerm');
      const lessonSel = host.querySelector('#zmBgLesson');
      const curEntry = () => ZM_TABLE.find(e => e.grade === gradeSel.value && e.subject === subjSel.value);
      const fillSubjects = () => {
        const rows = ZM_TABLE.filter(e => e.grade === gradeSel.value);
        subjSel.innerHTML = rows.map(e => '<option>' + e.subject + '</option>').join('');
        fillLessons();
      };
      const fillLessons = () => {
        const entry = curEntry();
        const list = entry ? (entry.terms[Number(termSel.value)] || []).flatMap(u =>
          u.lessons.map(l => u.unit + ' — ' + l.t)) : [];
        lessonSel.innerHTML = list.map((t, i) => '<option value="' + i + '">' + t + '</option>').join('');
      };
      const startEntry = (pref.pin && ZM_TABLE.find(e => e.id === pref.pin.id)) || zmCurrEntry || ZM_TABLE[0];
      gradeSel.value = startEntry.grade;
      fillSubjects();
      subjSel.value = startEntry.subject;
      termSel.value = String(zmTerm());
      fillLessons();
      if (pref.pin) lessonSel.value = String(pref.pin.idx | 0);
      gradeSel.addEventListener('change', fillSubjects);
      subjSel.addEventListener('change', fillLessons);
      termSel.addEventListener('change', fillLessons);
      host.querySelectorAll('[data-zm-bg-mode]').forEach(b => b.addEventListener('click', () => {
        zmBgSave({ mode: b.dataset.zmBgMode });
        zmPaintBackground(); mark();
        state.textContent = b.dataset.zmBgMode === 'none'
          ? 'اتشالت الخلفية، واختيارك اتحفظ.' : 'خلفية منهج الدرس شغالة وبتتغير كل يوم، واختيارك اتحفظ.';
      }));
      host.querySelectorAll('[data-zm-bg-preset]').forEach(b => b.addEventListener('click', () => {
        zmBgSave({ mode: 'preset', key: b.dataset.zmBgPreset });
        zmPaintBackground(); mark();
        state.textContent = 'اتطبقت الخلفية واتحفظ اختيارك.';
      }));
      host.querySelector('#zmBgShowLesson').addEventListener('click', () => {
        const entry = curEntry();
        if (!entry) return;
        /* Pinning a lesson also pins its term for the lesson list. */
        zmCurrOverride = { ...(zmCurrOverride || {}), term: Number(termSel.value) };
        zmBgSave({ mode: 'curr', pin: { id: entry.id, term: Number(termSel.value), idx: Number(lessonSel.value) } });
        zmPaintBackground(); mark();
        state.textContent = 'دي صورة الدرس اللي اخترته، واتحفظت لحد ما تغيّرها أو ترجع لدرس النهاردة.';
      });
      host.querySelector('#zmBgAuto').addEventListener('click', () => {
        zmBgSave({ mode: 'curr' });
        zmPaintBackground(); mark();
        state.textContent = 'رجعت لدرس النهاردة تلقائي، والصورة هتتغير كل يوم ومع كل درس.';
      });
      const fileInput = host.querySelector('.zm-bg-upload input');
      fileInput.addEventListener('change', () => {
        const file = fileInput.files && fileInput.files[0];
        if (!file) return;
        if (!file.type.startsWith('image/') || file.size > 8 * 1024 * 1024) {
          state.textContent = 'اختار صورة حجمها أقل من ٨ ميجا.';
          return;
        }
        const url = URL.createObjectURL(file);
        const img = new Image();
        img.onload = () => {
          URL.revokeObjectURL(url);
          const scale = Math.min(1, 1280 / Math.max(img.width, img.height));
          const canvas = document.createElement('canvas');
          canvas.width = Math.round(img.width * scale);
          canvas.height = Math.round(img.height * scale);
          canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
          try {
            /* Kept on this device only; never uploaded to the server. */
            zmStore.set('zm-academy-bg-custom', canvas.toDataURL('image/jpeg', 0.72));
            if (!zmStore.get('zm-academy-bg-custom')) throw new Error('quota');
            zmBgSave({ mode: 'custom' });
            zmPaintBackground(); mark();
            state.textContent = 'اتطبقت صورتك واتحفظت على جهازك، وما اترفعتش على السيرفر.';
          } catch (_) {
            state.textContent = 'الصورة كبيرة على مساحة الجهاز، جرّب صورة أصغر.';
          }
        };
        img.onerror = () => { URL.revokeObjectURL(url); state.textContent = 'ما قدرتش أقرأ الصورة دي، جرّب صورة تانية.'; };
        img.src = url;
      });
      mark();
    };

    /* Admin editor: update the curriculum table from the control panel. */
    if (page === 'admin.html') {
      const mount = () => {
        const sec = document.getElementById('sec-theme');
        if (!sec || document.getElementById('zmCurrEditor')) return;
        const card = document.createElement('div');
        card.className = 'card';
        card.id = 'zmCurrEditor';
        card.innerHTML = '<h3>صور دروس المنهج في الخلفية</h3>' +
          '<p class="muted small">الصورة الغنية بتتغير مع كل درس، في جميع المواد من أولى ابتدائي لتالتة ثانوي، وكل يوم تتبدل لدرس اليوم من جدول المنهج. الجدول بيتراجع كل سنة دراسية مع تغيرات المناهج (السنة الحالية ' + ZM_CURR_META.schoolYear + '، آخر مراجعة ' + ZM_CURR_META.reviewed + '). من هنا تثبّت الترم أو تعدّل دروس أي مادة، والحفظ بيوصّل لكل الطلاب.</p>' +
          '<label>الترم الحالي</label><select id="zmCurrTerm"><option value="0">تلقائي على حسب التاريخ</option><option value="1">الترم الأول</option><option value="2">الترم الثاني</option></select>' +
          '<label>تعديل الدروس (اختياري)</label><textarea id="zmCurrUnits" rows="6" dir="ltr" placeholder=\'{"philosophy-1sec":{"1":[["سقراط والتساؤل الفلسفي","socrates","philosophy-t1","38% 55%"]]}}\'></textarea>' +
          '<p class="muted small">الصيغة: رقم المادة ثم الترم ثم قائمة دروس [اسم الدرس، اسم الرسمة الخطية، مفتاح الصورة الغنية، موضع التركيز]. أرقام المواد: philosophy-1sec، psychology-2sec، science-4prim، أو أي صف ومادة بصيغة prim1-اللغة العربية. الصور الغنية المتاحة لكل مادة وترم بصيغة اسم العائلة ثم -t1 أو -t2، مثل arabic-t1 وmath-t2 وphysics-t1 وgeology-t2، إضافة إلى philosophy-logic وphilosophy-ethics وscience4-t1 وscience4-t2. سيبها فاضية للجدول الافتراضي.</p>' +
          '<div class="row" style="margin-top:10px"><button type="button" id="zmCurrSave">حفظ صور دروس المنهج</button></div>' +
          '<p class="small" id="zmCurrState" aria-live="polite"></p>';
        sec.appendChild(card);
        card.querySelector('#zmCurrSave').addEventListener('click', async () => {
          const state = card.querySelector('#zmCurrState');
          try {
            const raw = card.querySelector('#zmCurrUnits').value.trim();
            const units = raw ? JSON.parse(raw) : undefined;
            const term = Number(card.querySelector('#zmCurrTerm').value) || undefined;
            const cur = await window.api('/api/admin/platform/settings');
            const theme = { ...((cur.settings && cur.settings.theme) || {}), curriculum: { term, units } };
            await window.api('/api/admin/platform/settings', { method: 'PUT', body: JSON.stringify({ theme }) });
            state.textContent = 'اتحفظت، وصور الدروس هتتحدث عند الطلاب مع أول فتح.';
          } catch (e) { state.textContent = 'ما اتحفظتش: ' + (e.message || e); }
        });
      };
      mount();
      new MutationObserver(mount).observe(document.body, { childList: true, subtree: true });
    }
  } catch (_) {}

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
    new MutationObserver(fixAds).observe(document.body, { childList: true, subtree: true });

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

})();
