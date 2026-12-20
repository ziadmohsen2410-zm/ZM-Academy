// Each paid ad card carries its own size — صغير / متوسط / كبير — saved with the ad itself,
// so a big ad and a small ad can sit in the same place. The page's ad loader stamps the size
// it got from the API on the card as data-ad-size; this script turns that into the matching
// preset on that one card. «متوسط» is the size the card has always had, so an ad without a
// size (or an older payload that carries none) is left exactly as it is.
(function () {
  var CSS = [
    /* صغير: a narrow short banner, body copy hidden, smaller type */
    '.zm-paid-ad.zm-ad-size-sm{max-width:520px;justify-self:center;width:100%}',
    '.zm-paid-ad.zm-ad-size-sm .zm-paid-media{aspect-ratio:auto;height:104px}',
    '.zm-paid-ad.zm-ad-size-sm .zm-paid-ad-copy{padding:8px 10px 10px}',
    '.zm-paid-ad.zm-ad-size-sm .zm-paid-ad-copy b{font-size:13.5px}',
    '.zm-paid-ad.zm-ad-size-sm .zm-paid-ad-copy p{display:none}',
    '.zm-paid-ad.zm-ad-size-sm .zm-paid-cta{padding:6px 12px;font-size:12px}',
    /* كبير: a taller picture and larger type, still inside the page width */
    '.zm-paid-ad.zm-ad-size-lg .zm-paid-media{aspect-ratio:3/2}',
    '.zm-paid-ad.zm-ad-size-lg .zm-paid-ad-copy b{font-size:17px}',
    '.zm-paid-ad.zm-ad-size-lg .zm-paid-ad-copy p{font-size:14px}',
    '.zm-paid-ad.zm-ad-size-lg .zm-paid-cta{padding:10px 18px;font-size:14px}'
  ].join('\n');

  function styles() {
    var tag = document.getElementById('zm-ad-size-css');
    if (!tag) {
      tag = document.createElement('style');
      tag.id = 'zm-ad-size-css';
      document.head.appendChild(tag);
      tag.textContent = CSS;
    }
    return tag;
  }

  function sizeOf(card) {
    var value = String(card.getAttribute('data-ad-size') || '').toLowerCase();
    return value === 'sm' || value === 'lg' ? value : '';
  }

  function apply(card) {
    var value = sizeOf(card);
    if (!value) return; // medium: today's card, change nothing
    var want = 'zm-ad-size-' + value;
    var other = value === 'sm' ? 'zm-ad-size-lg' : 'zm-ad-size-sm';
    // Leave a card that already carries the right class alone: re-touching it would wake the
    // observer below and spin.
    if (card.classList.contains(want) && !card.classList.contains(other)) return;
    card.classList.remove('zm-ad-size-sm', 'zm-ad-size-lg');
    card.classList.add(want);
    styles();
  }

  // Slides sit in one grid cell, so the slot would otherwise stay as tall as its tallest
  // ad and leave a small card floating in empty space. While any ad carries its own size,
  // each card keeps its natural height and the slot follows the card on show.
  function fit(list) {
    var active = list.querySelector('.zm-paid-ad.on') || list.querySelector('.zm-paid-ad');
    if (!active) return;
    var height = Math.round(active.getBoundingClientRect().height);
    if (height > 0) list.style.height = height + 'px';
  }

  function scan() {
    var cards = document.querySelectorAll('.zm-paid-ad[data-ad-size]');
    for (var i = 0; i < cards.length; i++) apply(cards[i]);
    if (cards.length) {
      var tag = styles();
      if (!tag.dataset.fitted) {
        tag.textContent = CSS + '\n#zm-paid-ads-list{align-items:start;transition:height .35s ease}';
        tag.dataset.fitted = '1';
      }
      var lists = document.querySelectorAll('#zm-paid-ads-list');
      for (var j = 0; j < lists.length; j++) fit(lists[j]);
    }
  }

  scan();
  // The ads are fetched and rendered after this script runs, so watch the slot's list and
  // size each card as it arrives. Nothing else on the page is touched.
  var lists = document.querySelectorAll('#zm-paid-ads-list');
  for (var i = 0; i < lists.length; i++) {
    if (typeof MutationObserver === 'function') {
      new MutationObserver(scan).observe(lists[i], { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
    }
  }
  if (typeof window.addEventListener === 'function') {
    window.addEventListener('resize', scan);
    window.addEventListener('load', scan);
  }
})();
