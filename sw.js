/* FinançasPro - service worker
   - Arquivos do app: rede primeiro, com cópia em cache para abrir sem internet.
   - Bibliotecas externas (Chart.js, ícones, XLSX, Supabase, fontes): usa o cache e atualiza em segundo plano.
   - Dados (Supabase/nuvem) e qualquer requisição que não seja GET: nunca passam pelo cache.
   Para forçar atualização do app nos aparelhos, troque o número de VERSION. */
const VERSION = 'v24';
const APP_CACHE = `financaspro-app-${VERSION}`;
const LIB_CACHE = `financaspro-lib-${VERSION}`;
const APP_FILES = [
  './', './index.html', './manifest.webmanifest',
  './css/tailwind.css', './css/styles.css',
  './js/boot-head.js', './js/boot-body.js', './js/app.js',
  './js/supabase-sync.js', './js/pwa.js', './js/ux-enhancements.js',
  './icons/icon-192.png', './icons/icon-512.png',
  './icons/icon-maskable-192.png', './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png', './icons/favicon-48.png', './icons/logo-nubank.png', './icons/logo-mercadopago.png'
];
const LIB_HOSTS = [
  'cdn.jsdelivr.net', 'unpkg.com', 'cdn.sheetjs.com',
  'fonts.googleapis.com', 'fonts.gstatic.com'
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(APP_CACHE).then((c) => c.addAll(APP_FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => ![APP_CACHE, LIB_CACHE].includes(k)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Arquivos do próprio app: rede primeiro, cache como reserva
  if (url.origin === self.location.origin) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) { const copy = res.clone(); caches.open(APP_CACHE).then((c) => c.put(req, copy)); }
          return res;
        })
        .catch(() => caches.match(req).then((hit) => hit || (req.mode === 'navigate' ? caches.match('./index.html') : undefined)))
    );
    return;
  }

  // Bibliotecas externas conhecidas: cache primeiro, atualiza em segundo plano
  if (LIB_HOSTS.includes(url.hostname)) {
    event.respondWith(
      caches.open(LIB_CACHE).then((cache) =>
        cache.match(req).then((hit) => {
          const fresh = fetch(req).then((res) => { if (res && (res.ok || res.type === 'opaque')) cache.put(req, res.clone()); return res; }).catch(() => hit);
          return hit || fresh;
        })
      )
    );
  }
  // Qualquer outro endereço (ex.: Supabase) segue direto para a rede
});
