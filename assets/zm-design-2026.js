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
        '<a href="./assistant.html">المساعد الذكي</a>' +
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
    'philosophy-logic-1sec.html', 'psychology-sociology-2sec.html', 'assistant.html'];
  if (publicPages.includes(page) && !document.querySelector('.zm-bottom-nav')) {
    const nav = document.createElement('nav');
    nav.className = 'zm-bottom-nav';
    nav.setAttribute('aria-label', 'التنقل الرئيسي');
    const items = [
      ['./index.html', '⌂', 'الرئيسية', page === 'index.html' || page === ''],
      ['./index.html#subjects', '▤', 'المواد', false],
      ['./index.html#teachers', '♟', 'المدرسين', false],
      ['./assistant.html', '✦', 'المساعد', page === 'assistant.html'],
      ['./login.html', '◉', 'دخول الطالب', false]
    ];
    nav.innerHTML = items.map(([href, icon, label, active]) =>
      '<a href="' + href + '"' + (active ? ' class="active" aria-current="page"' : '') +
      '><span aria-hidden="true">' + icon + '</span>' + label + '</a>').join('');
    document.body.appendChild(nav);
    document.body.classList.add('zm-has-bottom-nav');
  }
})();
