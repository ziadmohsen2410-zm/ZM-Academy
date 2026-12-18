// The paid ad card has one size setting for the whole site, chosen in the admin panel.
// Every page that renders an ad loads this: it asks for the saved size and applies the
// matching preset. «متوسط» is the size the card has always had, so with no choice made
// (or no answer from the API) nothing is applied at all and the page is exactly as before.
(function () {
  var KEY = 'zm_ad_size_v1';
  var API = new URLSearchParams(location.search).get('api') === 'preview'
    ? 'https://zm-academy-api-preview.ziadmohsen4567.workers.dev'
    : 'https://zm-academy-api.ziadmohsen4567.workers.dev';

  var CSS = [
    /* صغير: a short banner, body copy hidden, smaller type */
    'body.zm-ad-size-sm .zm-paid-ads{max-width:520px}',
    'body.zm-ad-size-sm .zm-paid-ads-inner{padding:8px}',
    'body.zm-ad-size-sm .zm-paid-media{aspect-ratio:auto;height:104px}',
    'body.zm-ad-size-sm .zm-paid-ad-copy{padding:8px 10px 10px}',
    'body.zm-ad-size-sm .zm-paid-ad-copy b{font-size:13.5px}',
    'body.zm-ad-size-sm .zm-paid-ad-copy p{display:none}',
    'body.zm-ad-size-sm .zm-paid-cta{padding:6px 12px;font-size:12px}',
    /* كبير: a taller picture and larger type, still inside the page width */
    'body.zm-ad-size-lg .zm-paid-ads{max-width:860px}',
    'body.zm-ad-size-lg .zm-paid-media{aspect-ratio:4/3}',
    'body.zm-ad-size-lg .zm-paid-ad-copy b{font-size:17px}',
    'body.zm-ad-size-lg .zm-paid-ad-copy p{font-size:14px}',
    'body.zm-ad-size-lg .zm-paid-cta{padding:10px 18px;font-size:14px}'
  ].join('\n');

  function apply(size) {
    var value = size === 'sm' || size === 'lg' ? size : 'md';
    document.body.classList.remove('zm-ad-size-sm', 'zm-ad-size-md', 'zm-ad-size-lg');
    if (value === 'md') return; // today's size: change nothing
    document.body.classList.add('zm-ad-size-' + value);
    var style = document.getElementById('zm-ad-size-css');
    if (!style) {
      style = document.createElement('style');
      style.id = 'zm-ad-size-css';
      document.head.appendChild(style);
    }
    style.textContent = CSS;
  }

  function remembered() {
    try {
      var raw = sessionStorage.getItem(KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || (Date.now() - Number(parsed.at || 0)) > 60 * 1000) return null;
      return parsed.size || null;
    } catch (e) { return null; }
  }

  function paint(size) {
    try { sessionStorage.setItem(KEY, JSON.stringify({ size: size, at: Date.now() })); } catch (e) {}
    apply(size);
  }

  var cached = remembered();
  if (cached) { paint(cached); return; }

  fetch(API + '/api/public/settings', { headers: { Accept: 'application/json' } })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (d) {
      var size = d && d.settings && d.settings.general ? d.settings.general.adSize : '';
      paint(size || 'md');
    })
    .catch(function () { /* no answer: keep today's size */ });
})();
