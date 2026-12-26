// Lets UnoCalc open without internet. Online, the newest files always win.
const CACHE = 'unocalc-v1';
const FILES = ['./', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});

// Other apps can share this address, so only remove caches that belong to UnoCalc.
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('unocalc-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const { request } = e;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  const own = url.href.startsWith(self.registration.scope);
  const font = url.host === 'fonts.googleapis.com' || url.host === 'fonts.gstatic.com';
  if (!own && !font) return;

  const store = res => {
    if (res.ok) { const copy = res.clone(); e.waitUntil(caches.open(CACHE).then(c => c.put(request, copy))); }
    return res;
  };
  const cached = () => caches.open(CACHE).then(c => c.match(request, { ignoreSearch: own }));

  if (font) {
    e.respondWith(cached().then(hit => hit || fetch(request).then(store)));
  } else {
    e.respondWith(fetch(request).then(store).catch(async () =>
      await cached() || (request.mode === 'navigate' && await (await caches.open(CACHE)).match('./')) || Response.error()));
  }
});
