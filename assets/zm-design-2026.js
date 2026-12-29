/* ZM Academy 2026 design layer — navigation/presentation helpers only.
   No authentication, security or permission logic is changed here. */
(() => {
  'use strict';
  const page = (location.pathname.split('/').pop() || 'index.html').toLowerCase();

  /* Dark / light toggle on pages that do not already have one. */
  try {
    const key = 'zm-academy-theme';
    const saved = localStorage.getItem(key);
    if (saved === 'light' || saved === 'dark') {
      document.documentElement.setAttribute('data-zm-mode', saved);
      document.body.classList.toggle('light', saved === 'light');
      if (document.body.dataset.theme !== undefined) document.body.dataset.theme = saved;
    }
    if (!document.getElementById('themeToggle') && !document.querySelector('.theme-toggle')) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'theme-toggle zm26-theme';
      btn.setAttribute('aria-label', 'تبديل الوضع الداكن والفاتح');
      btn.textContent = document.documentElement.getAttribute('data-zm-mode') === 'light' ? 'الوضع الداكن' : 'الوضع الفاتح';
      btn.style.cssText = 'position:fixed;top:calc(10px + env(safe-area-inset-top,0px));inset-inline-end:12px;z-index:80;padding:9px 14px;border-radius:999px;font-weight:800;cursor:pointer';
      btn.addEventListener('click', () => {
        const next = document.documentElement.getAttribute('data-zm-mode') === 'light' ? 'dark' : 'light';
        document.documentElement.setAttribute('data-zm-mode', next);
        document.body.classList.toggle('light', next === 'light');
        document.body.dataset.theme = next;
        btn.textContent = next === 'light' ? 'الوضع الداكن' : 'الوضع الفاتح';
        try { localStorage.setItem(key, next); } catch (_) {}
      });
      document.body.appendChild(btn);
    }
  } catch (_) {}

  /* Homepage: clear portal actions + teacher-ad spaces (admin-managed ads
     keep loading into their existing slots above). */
  if (page === 'index.html' || page === '') {
    const hero = document.querySelector('.hero .container') || document.querySelector('.hero');
    if (hero && !document.querySelector('.zm-portal-bar')) {
      const bar = document.createElement('nav');
      bar.className = 'zm-portal-bar';
      bar.setAttribute('aria-label', 'بوابات الأكاديمية');
      bar.innerHTML =
        '<a href="./teachers.html">المدرسين</a>' +
        '<a href="./teacher.html">دخول المدرس</a>' +
        '<a href="./parent.html">ولي الأمر</a>' +
        '<a href="./register.html">تسجيل طالب جديد</a>' +
        '<a href="https://wa.me/201115336341" target="_blank" rel="noopener noreferrer">تواصل مع الدكتور</a>';
      hero.appendChild(bar);
    }
    const teachers = document.getElementById('teachers');
    if (teachers && !document.getElementById('teacherAds')) {
      const sec = document.createElement('section');
      sec.id = 'teacherAds';
      sec.setAttribute('aria-label', 'إعلانات المدرسين');
      sec.innerHTML =
        '<div class="container"><div class="section-head"><div class="eyebrow">TEACHER ADS</div>' +
        '<h2>إعلانات المدرسين</h2><p>مساحات إعلانية لمدرسين الأكاديمية والراعي الرسمي</p></div>' +
        '<div class="zm-teacher-ads">' +
        '<div class="zm-teacher-ad"><b>مكانك هنا يا مستر</b><p>اعلن عن مادتك ومواعيدك لطلاب الأكاديمية</p>' +
        '<a class="btn" href="https://wa.me/201115336341" target="_blank" rel="noopener noreferrer">احجز مساحتك</a></div>' +
        '<div class="zm-teacher-ad"><b>الراعي الرسمي للأكاديمية</b><p>مساحة الراعي الرسمي وشعار الشريك</p>' +
        '<a class="btn outline" href="https://wa.me/201115336341" target="_blank" rel="noopener noreferrer">تواصل مع الإدارة</a></div>' +
        '</div></div>';
      teachers.after(sec);
    }
  }

  /* Mobile bottom navigation on public pages (desktop keeps the top bar). */
  const publicPages = ['index.html', '', 'apps.html', 'welcome.html',
    'philosophy-logic-1sec.html', 'psychology-sociology-2sec.html'];
  if (publicPages.includes(page) && !document.querySelector('.zm-bottom-nav')) {
    const nav = document.createElement('nav');
    nav.className = 'zm-bottom-nav';
    nav.setAttribute('aria-label', 'التنقل الرئيسي');
    const items = [
      ['./index.html', '⌂', 'الرئيسية', page === 'index.html' || page === ''],
      ['./index.html#subjects', '▤', 'المواد', false],
      ['./index.html#teachers', '♟', 'المدرسين', false],
      ['./parent.html', '◎', 'ولي الأمر', false],
      ['./login.html', '◉', 'دخول الطالب', false]
    ];
    nav.innerHTML = items.map(([href, icon, label, active]) =>
      '<a href="' + href + '"' + (active ? ' class="active" aria-current="page"' : '') +
      '><span aria-hidden="true">' + icon + '</span>' + label + '</a>').join('');
    document.body.appendChild(nav);
    document.body.classList.add('zm-has-bottom-nav');
  }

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

  /* Parent portal: simple summary strip at the top of the dashboard. */
  try {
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

})();
