// Offline cache. Bump VERSION with every upload (and APP_VERSION in app.js) so phones pick up the new files.
const VERSION = 'gng-12';
const FILES = ['./', 'index.html', 'app.js', 'core.js', 'worklet.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES))); self.skipWaiting(); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION).map(k => caches.delete(k)))));
  self.clients.claim();
});
// Network first, cache as fallback. no-cache makes the browser revalidate with GitHub
// instead of reusing its 10-minute HTTP copy, so an upload shows on the next open.
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then(r => {
    const copy = r.clone();
    caches.open(VERSION).then(c => c.put(e.request, copy));
    return r;
  }).catch(() => caches.match(e.request)));
});
