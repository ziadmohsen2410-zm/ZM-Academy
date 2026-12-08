/* ZM Academy — طبقة اتصال مرنة.
   الهدف: الصفحة تفتح وتفضل شغالة لو السيرفر وقع أو رجّع خطأ أو كان بطيء.
   - إعادة محاولة صامتة مرتين قبل الاستسلام.
   - آخر بيانات ناجحة تتخزن محليًا وتتعرض لو الاتصال فشل.
   - رسالة عربية واحدة واضحة بدل رسائل متفرقة. */
(function () {
  var CACHE_PREFIX = "zm_api_cache_v1:";
  var MAX_AGE_MS = 1000 * 60 * 60 * 24 * 14;
  var DEFAULTS = { timeout: 9000, retries: 2, backoff: [600, 1600] };
  var bannerEl = null;
  var bannerRetry = null;

  function nowKey(url) {
    try {
      var u = new URL(url, location.href);
      return CACHE_PREFIX + u.pathname + (u.search || "");
    } catch (e) {
      return CACHE_PREFIX + String(url);
    }
  }

  function readCache(url) {
    try {
      var raw = localStorage.getItem(nowKey(url));
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return null;
      if (!parsed.savedAt || Date.now() - parsed.savedAt > MAX_AGE_MS) return null;
      return parsed.value;
    } catch (e) {
      return null;
    }
  }

  function writeCache(url, value) {
    try {
      if (value === undefined || value === null) return;
      localStorage.setItem(nowKey(url), JSON.stringify({ savedAt: Date.now(), value: value }));
    } catch (e) {
      /* التخزين ممتلئ أو ممنوع — الصفحة تكمل عادي */
    }
  }

  function ensureBanner() {
    if (bannerEl && document.body.contains(bannerEl)) return bannerEl;
    bannerEl = document.createElement("div");
    bannerEl.id = "zm-net-banner";
    bannerEl.setAttribute("role", "status");
    bannerEl.setAttribute("dir", "rtl");
    bannerEl.style.cssText = [
      "position:fixed", "inset-inline:10px", "top:10px", "z-index:2147483000",
      "display:none", "align-items:center", "gap:10px",
      "padding:10px 12px", "border-radius:14px",
      "background:#111111", "color:#FFF7E3",
      "border:1px solid rgba(217,164,65,.65)",
      "box-shadow:0 10px 26px rgba(0,0,0,.38)",
      "font:600 13px/1.5 system-ui,-apple-system,'Segoe UI',Tahoma,sans-serif",
      "text-align:right"
    ].join(";");
    var text = document.createElement("span");
    text.id = "zm-net-banner-text";
    text.style.cssText = "flex:1;min-width:0";
    var retry = document.createElement("button");
    retry.type = "button";
    retry.textContent = "إعادة المحاولة";
    retry.style.cssText = [
      "flex:none", "border:1px solid rgba(217,164,65,.75)", "background:transparent",
      "color:#E7C77A", "border-radius:10px", "padding:6px 10px",
      "font:600 12px/1 system-ui,Tahoma,sans-serif", "cursor:pointer"
    ].join(";");
    retry.addEventListener("click", function () {
      if (typeof bannerRetry === "function") bannerRetry();
    });
    var close = document.createElement("button");
    close.type = "button";
    close.setAttribute("aria-label", "إغلاق التنبيه");
    close.textContent = "×";
    close.style.cssText = [
      "flex:none", "border:0", "background:transparent", "color:#E7C77A",
      "font:700 18px/1 system-ui,Tahoma,sans-serif", "cursor:pointer", "padding:0 2px"
    ].join(";");
    close.addEventListener("click", function () { hideBanner(); });
    bannerEl.appendChild(text);
    bannerEl.appendChild(retry);
    bannerEl.appendChild(close);
    (document.body || document.documentElement).appendChild(bannerEl);
    return bannerEl;
  }

  function showBanner(message, onRetry) {
    var el = ensureBanner();
    var text = el.querySelector("#zm-net-banner-text");
    if (text) text.textContent = message;
    bannerRetry = typeof onRetry === "function" ? onRetry : null;
    var retryBtn = el.querySelectorAll("button")[0];
    if (retryBtn) retryBtn.style.display = bannerRetry ? "inline-block" : "none";
    el.style.display = "flex";
  }

  function hideBanner() {
    if (bannerEl) bannerEl.style.display = "none";
  }

  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function shouldRetryStatus(status) {
    return status === 0 || status === 429 || status === 408 || status >= 500;
  }

  /* يرجع Response حقيقي. يرفع استثناء فقط لما كل المحاولات تفشل. */
  async function fetchWithRetry(url, init, options) {
    var opts = Object.assign({}, DEFAULTS, options || {});
    var attempts = Math.max(1, Number(opts.retries || 0) + 1);
    var lastError = null;
    for (var i = 0; i < attempts; i++) {
      var controller = null;
      var timer = null;
      var requestInit = Object.assign({}, init || {});
      try {
        if (typeof AbortController === "function" && opts.timeout) {
          controller = new AbortController();
          requestInit.signal = controller.signal;
          timer = setTimeout(function () { controller.abort(); }, opts.timeout);
        }
        var response = await fetch(url, requestInit);
        if (timer) { clearTimeout(timer); timer = null; }
        if (i < attempts - 1 && shouldRetryStatus(response.status)) {
          await sleep(opts.backoff[Math.min(i, opts.backoff.length - 1)]);
          continue;
        }
        return response;
      } catch (error) {
        if (timer) { clearTimeout(timer); timer = null; }
        lastError = error;
        if (i < attempts - 1) {
          await sleep(opts.backoff[Math.min(i, opts.backoff.length - 1)]);
          continue;
        }
      }
    }
    var failure = new Error("network");
    failure.cause = lastError;
    failure.isNetworkError = true;
    throw failure;
  }

  /* طلب GET مع تخزين آخر نتيجة ناجحة وعرضها لو الاتصال فشل. */
  async function getJson(url, init, options) {
    var response = null;
    var data = null;
    try {
      response = await fetchWithRetry(url, init, options);
      try { data = await response.json(); } catch (e) { data = null; }
      if (response.ok && data && data.success !== false) {
        writeCache(url, data);
        hideBanner();
        return data;
      }
      if (!shouldRetryStatus(response.status) && response.status !== 200) {
        // 401/403/404 — مش مشكلة اتصال، سلّمها للصفحة زي ما هي.
        var err = new Error("http");
        err.status = response.status;
        err.data = data;
        throw err;
      }
    } catch (error) {
      if (error && error.status && !shouldRetryStatus(error.status)) throw error;
    }
    var cached = readCache(url);
    if (cached) {
      showBanner("مفيش اتصال بالسيرفر دلوقتي — بنعرض آخر بيانات محفوظة عندك.");
      return cached;
    }
    showBanner("مفيش اتصال بالسيرفر. جرّب تاني بعد لحظات.");
    var offline = new Error("offline");
    offline.isOffline = true;
    throw offline;
  }

  window.ZmResilient = {
    fetchWithRetry: fetchWithRetry,
    getJson: getJson,
    readCache: readCache,
    writeCache: writeCache,
    showBanner: showBanner,
    hideBanner: hideBanner
  };
})();
