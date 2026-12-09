// Renders the subject rows inside the homepage stage cards from the subjects stored in the
// database, so a subject added in the admin panel shows up on the site without editing the page.
// The markup has to stay byte-identical to the static cards that shipped before: the test asserts
// that this renderer produces exactly the strings index.html already carries for today's subjects.
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.ZmSubjectCards = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  // A subject gets a link only when a page exists for that exact grade and name.
  var PAGES = {
    'الصف الأول الثانوي|الفلسفة والمنطق': './philosophy-logic-1sec.html',
    'الصف الثاني الثانوي|علم النفس والاجتماع': './psychology-sociology-2sec.html'
  };
  // The order the grades are taught in, so the cards keep the order they always had.
  var GRADE_RANK = ['الصف الأول الثانوي', 'الصف الثاني الثانوي', 'الصف الثالث الثانوي'];
  var MORE = 'تفاصيل المادة ›';

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function key(grade, name) {
    return String(grade || '').trim() + '|' + String(name || '').trim();
  }

  function pageFor(grade, name) {
    return PAGES[key(grade, name)] || '';
  }

  function stageFor(grade) {
    var g = String(grade || '');
    if (/ابتدائي/.test(g)) return 'primary';
    if (/إعدادي/.test(g)) return 'prep';
    if (/ثانوي/.test(g)) return 'secondary';
    return '';
  }

  function rowHtml(subject) {
    var grade = String((subject && subject.grade) || '').trim();
    var name = String((subject && subject.name) || '').trim();
    var inner = '<span class="stage-grade">' + esc(grade) + '</span><b>' + esc(name) + '</b>' +
      '<span class="stage-more">' + MORE + '</span>';
    var href = subject && subject.href !== undefined ? subject.href : pageFor(grade, name);
    return href
      ? '<a class="stage-subject" href="' + esc(href) + '">' + inner + '</a>'
      : '<div class="stage-subject">' + inner + '</div>';
  }

  function sortSubjects(list) {
    return (list || []).slice().sort(function (a, b) {
      var ra = GRADE_RANK.indexOf(String((a && a.grade) || '').trim());
      var rb = GRADE_RANK.indexOf(String((b && b.grade) || '').trim());
      if (ra < 0) ra = 99;
      if (rb < 0) rb = 99;
      if (ra !== rb) return ra - rb;
      var na = String((a && a.name) || '');
      var nb = String((b && b.name) || '');
      return na < nb ? -1 : na > nb ? 1 : 0;
    });
  }

  function group(subjects) {
    var out = { primary: [], prep: [], secondary: [] };
    sortSubjects(subjects).forEach(function (subject) {
      var stage = stageFor(subject && subject.grade);
      if (stage && out[stage]) out[stage].push(subject);
    });
    return out;
  }

  return { esc: esc, pageFor: pageFor, stageFor: stageFor, rowHtml: rowHtml, sortSubjects: sortSubjects, group: group };
});
