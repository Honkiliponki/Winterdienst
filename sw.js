/* Service Worker: App offline, Kartenkacheln aus dem Cache */
const CORE_CACHE = 'wd-core-v9';
const TILE_CACHE = 'wd-tiles';
const CORE = ['./', 'index.html', 'app.js', 'manifest.webmanifest', 'leaflet/leaflet.js', 'leaflet/leaflet.css',
  'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/logo.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CORE_CACHE).then((c) => c.addAll(CORE)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CORE_CACHE && k !== TILE_CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.hostname.endsWith('bayernwolke.de')) {
    e.respondWith(caches.open(TILE_CACHE).then(async (c) => {
      const hit = await c.match(req.url);
      if (hit) return hit;
      try { const r = await fetch(req); if (r.ok || r.type === 'opaque') c.put(req.url, r.clone()); return r; }
      catch (err) { return new Response('', { status: 504 }); }
    }));
    return;
  }
  if (url.origin === self.location.origin) {
    // erst Netz (für Updates), ohne Netz aus dem Cache
    e.respondWith(fetch(req).then((r) => {
      if (r.ok) { const copy = r.clone(); caches.open(CORE_CACHE).then((c) => c.put(req.mode === 'navigate' ? './' : req, copy)); }
      return r;
    }).catch(async () => (await caches.match(req.mode === 'navigate' ? './' : req, { ignoreSearch: true })) || caches.match('./')));
  }
});
