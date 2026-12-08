'use strict';
const CACHE_NAME = 'zm-academy-v21';
const HTML_CACHE = 'zm-academy-html-v21';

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
      try {
        const fresh = await fetch(new Request(e.request, { cache: 'no-store' }));
        const cache = await caches.open(HTML_CACHE);
        cache.put(e.request, fresh.clone());
        return fresh;
      } catch {
        const cached = await caches.match(e.request);
        return cached || Response.error();
      }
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
