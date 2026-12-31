'use strict';
const CACHE_NAME = 'zm-academy-v51';
const HTML_CACHE = 'zm-academy-html-v33';

self.addEventListener('install', e => { self.skipWaiting(); });

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    const keep = new Set([CACHE_NAME, HTML_CACHE]);
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => !keep.has(k)).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

const isHTMLRequest = (request) => {
  if (request.mode === 'navigate') return true;
  const accept = request.headers.get('accept') || '';
  return accept.includes('text/html');
};

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  let url;
  try { url = new URL(e.request.url); } catch { return; }
  if (url.origin !== self.location.origin) return;

  // Pages are always fetched from the network so a deploy is visible immediately.
  if (isHTMLRequest(e.request)) {
    e.respondWith((async () => {
      // Never leave the phone on a blank page while the network crawls:
      // if the fresh page takes over 2.5s and a saved copy exists, show
      // the saved copy now and refresh the cache in the background.
      const cached = await caches.match(e.request);
      const network = fetch(new Request(e.request, { cache: 'no-store' })).then(async fresh => {
        const cache = await caches.open(HTML_CACHE);
        cache.put(e.request, fresh.clone());
        return fresh;
      });
      if (!cached) {
        try { return await network; } catch { return Response.error(); }
      }
      const winner = await Promise.race([
        network.catch(() => null),
        new Promise(resolve => setTimeout(() => resolve(null), 2500))
      ]);
      return winner || cached;
    })());
    return;
  }

  // Static assets stay cache-first for speed.
  e.respondWith((async () => {
    const cached = await caches.match(e.request);
    if (cached) return cached;
    const fresh = await fetch(e.request);
    if (fresh && fresh.ok) {
      const cache = await caches.open(CACHE_NAME);
      cache.put(e.request, fresh.clone());
    }
    return fresh;
  })());
});

// ---- phone notifications (web push) ----
self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; }
  catch { data = { body: event.data ? event.data.text() : '' }; }
  const title = data.title || 'ZM Academy';
  const options = {
    body: data.body || '',
    icon: './assets/brand-logo.png',
    badge: './assets/brand-logo.png',
    dir: 'rtl',
    lang: 'ar',
    tag: data.tag || 'zm-notification',
    renotify: !!data.important,
    data: { link: data.link || '', type: data.type || 'general' }
  };
  if (data.important) options.vibrate = [120, 60, 120];
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const link = (event.notification.data && event.notification.data.link) || '';
  const target = new URL('./student.html' + (link ? '#' + encodeURIComponent(link) : ''), self.registration.scope).href;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windows) {
      if (client.url.startsWith(self.registration.scope)) {
        await client.focus();
        if ('navigate' in client) await client.navigate(target);
        return;
      }
    }
    await self.clients.openWindow(target);
  })());
});
