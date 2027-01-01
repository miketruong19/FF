// Service worker: keeps a copy of the app so it works with no network.
// Strategy: try the network first (so updates show right away). If it fails, or hasn't answered in
// SLOW_MS (one bar of Wi-Fi in a basement), use the saved copy; a late answer still updates the cache.
const CACHE = 'family-feud-v26';
const SLOW_MS = 3000;
// './' is the app on every host; Cloudflare redirects /index.html to /, so it isn't listed separately.
const FILES = ['./', './app.js', './xlsx.mini.min.js', './manifest.webmanifest',
  './game-night.csv', './filipino-vietnamese-family.csv', './family-questions.csv', './two-families.csv', './christmas.csv',
  './pamily-pheud.csv', './pamily-christmas.csv', './new-year.csv', './trivia.csv'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  // The TV relay's room calls and socket are live data: never cached, never answered from the cache.
  const path = new URL(e.request.url).pathname;
  if (path.includes('/api/') || path.endsWith('/ws')) return;
  const saved = () => caches.match(e.request, { ignoreSearch: true })
    // Offline, any page of the app (a Home Screen launch, /index.html) opens the saved app.
    .then((hit) => hit || (e.request.mode === 'navigate' ? caches.match('./') : null));
  const net = fetch(e.request).then((res) => {
    if (res && res.ok && !res.redirected) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
    return res;
  });
  e.respondWith(new Promise((resolve) => {
    let done = false;
    const answer = (res) => { if (!done) { done = true; resolve(res); } };
    // Slow network: the saved copy if there is one; with none, keep waiting for the network.
    const slow = setTimeout(() => saved().then((hit) => { if (hit) answer(hit); }), SLOW_MS);
    net.then((res) => { clearTimeout(slow); answer(res); })
      .catch(() => { clearTimeout(slow); saved().then((hit) => answer(hit || Response.error())); });
  }));
  e.waitUntil(net.catch(() => {}));   // let a late answer finish updating the cache
});
