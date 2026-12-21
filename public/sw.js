// Abre instantâneo e resiste a queda de rede. Dados da agenda nunca são guardados aqui.
const CACHE = 'agenda-v1';
const SHELL = ['/', '/admin', '/style.css', '/app.js', '/admin.js', '/ui.js', '/parse.js', '/brand.js', '/config.js',
  '/fonts/marcellus-latin-400-normal.woff2', '/fonts/figtree-latin-wght-normal.woff2', '/icons/icon-192.png'];
self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(caches.keys()
  .then((k) => Promise.all(k.filter((x) => x !== CACHE).map((x) => caches.delete(x)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || /^\/(api|calendario)\//.test(url.pathname)) return;
  e.respondWith(fetch(e.request).then((res) => {
    if (res.ok && !url.search) { const copy = res.clone(); e.waitUntil(caches.open(CACHE).then((c) => c.put(e.request, copy))); }
    return res;
  }).catch(async () => (await caches.match(e.request, { ignoreSearch: true })) || Response.error()));
});
