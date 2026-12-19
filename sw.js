const CACHE = 'numerika-prospect-v23';
const SHELL = ['./', './index.html', './app.css', './i18n-en.js', './prefs.js', './fonts/jakarta-latin.woff2', './fonts/jakarta-latin-ext.woff2', './sync.js', './app.js', './globe.js', './tex/earth-color.jpg', './tex/earth-relief.jpg', './vendor/d3-array.min.js', './vendor/d3-geo.min.js', './vendor/geo.js', './vendor/countries.js', './vendor/cities.js', './tex/earth-night.jpg', './tex/clouds.jpg', './manifest.webmanifest', './icons/pw-icon-192.png', './icons/pw-icon-512.png', './icons/pw-icon-maskable-512.png', './icons/pw-mark-128.png', './icons/pw-orb-128.png', './map.js', './modele-import-prospects.csv'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  // Réseau d'abord (pour recevoir les mises à jour), cache si hors connexion.
  // Toujours vérifier auprès du serveur (pas de vieux fichier gardé par le navigateur).
  e.respondWith(fetch(req.mode === 'navigate' ? req : new Request(req, { cache: 'no-cache' })).then(res => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
    return res;
  }).catch(() => caches.match(req, { ignoreSearch: true }).then(r => r || (req.mode === 'navigate' ? caches.match('./index.html') : undefined))));
});
