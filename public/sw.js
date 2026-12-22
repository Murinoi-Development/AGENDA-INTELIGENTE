// Abre instantâneo e resiste a queda de rede. Dados da agenda nunca são guardados aqui.
const CACHE = 'agenda-v19';
const ROOT = new URL('.', self.location).pathname; // "/" ou "/agenda/"
const SHELL = ['./', './admin', './style.css', './app.js', './admin.js', './ui.js', './parse.js', './brand.js', './reminders.js', './mirror.js', './pricing.js', './painel.js', './atender.js', './conversa.js', './voltar.js', './voz.js', './comando.js', './aovivo.js', './captura.js', './servicos.js', './config.js',
  './fonts/marcellus-latin-400-normal.woff2', './fonts/figtree-latin-wght-normal.woff2', './icons/icon-192.png'];
self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(caches.keys()
  .then((k) => Promise.all(k.filter((x) => x.startsWith('agenda-') && x !== CACHE).map((x) => caches.delete(x)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || !url.pathname.startsWith(ROOT) || /^(api|calendario)\//.test(url.pathname.slice(ROOT.length))) return;
  // Confere sempre se há versão nova, mesmo que a hospedagem mande guardar os arquivos por horas.
  e.respondWith((e.request.mode === 'navigate' ? fetch(e.request) : fetch(e.request, { cache: 'no-cache' })).then((res) => {
    if (res.ok && !url.search) { const copy = res.clone(); e.waitUntil(caches.open(CACHE).then((c) => c.put(e.request, copy))); }
    return res;
  }).catch(async () => (await caches.match(e.request, { ignoreSearch: true })) || Response.error()));
});

// O aviso chega sem conteúdo; o texto vem do nosso servidor, usando a sessão do painel.
self.addEventListener('push', (e) => e.waitUntil((async () => {
  let n = { title: 'Agenda', body: 'Há novidades na sua agenda.' };
  try { const r = await fetch(`${ROOT}api/admin/notice`); if (r.ok) n = await r.json(); } catch { /* usa o texto padrão */ }
  await self.registration.showNotification(n.title, { body: n.body, icon: `${ROOT}icons/icon-192.png` });
})()));
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then((list) => {
    const open = list.find((c) => new URL(c.url).pathname === `${ROOT}admin`);
    return open ? open.focus() : self.clients.openWindow(`${ROOT}admin`);
  }));
});
