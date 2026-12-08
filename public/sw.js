// Minimal service worker: makes the HRMS installable and caches static assets.
// Pages and API calls always go to the network (attendance must be live).
const CACHE = 'hrms-static-v3';
// app.css / punch.js are versioned by content hash and come from the network (HTTP cache).
const ASSETS = ['/app-icon-192.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (ASSETS.includes(url.pathname + url.search) || url.pathname.startsWith('/app-icon-')) {
    e.respondWith(caches.match(e.request).then((r) => r || fetch(e.request)));
  }
});
