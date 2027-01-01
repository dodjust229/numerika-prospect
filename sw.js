const CACHE = 'numerika-prospect-v42';
const SHELL = ['./', './index.html', './app.css', './i18n-en.js', './prefs.js', './fonts/jakarta-latin.woff2', './fonts/jakarta-latin-ext.woff2', './sync.js', './formation.js', './formation.css', './app.js', './space.js', './globe.js', './tex/earth-color.jpg', './tex/earth-relief.jpg', './vendor/d3-array.min.js', './vendor/d3-geo.min.js', './vendor/geo.js', './vendor/countries.js', './vendor/cities.js', './tex/earth-night.jpg', './tex/clouds.jpg', './manifest.webmanifest', './icons/pw-icon-192.png', './icons/pw-icon-512.png', './icons/pw-icon-maskable-512.png', './icons/pw-mark-128.png', './icons/pw-badge-96.png', './icons/pw-orb-128.png', './map.js', './salut/salut.webm', './salut/debut.webp', './salut/pose.webp', './modele-import-prospects.csv'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE && !k.startsWith('np-media')).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
// Démarrage rapide même sur un réseau lent :
// - la page : réseau d'abord, mais pas plus de 3 s d'attente, sinon la copie gardée ;
// - les fichiers de cette version (?v=…) : la copie gardée tout de suite ;
// - le reste (images, polices) : la copie gardée tout de suite, mise à jour en arrière-plan.
const VER = CACHE.split('-v').pop();
const put = (req, res) => { if (res && res.ok && res.type === 'basic') { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); } return res; };
// La vidéo est demandée par morceaux : la copie gardée est servie de la même façon, donc aussi hors connexion.
async function part(req) {
  const hit = await caches.match(req.url), m = /bytes=(\d+)-(\d*)/.exec(req.headers.get('range')); if (!hit || !m) return fetch(req);
  const buf = await hit.arrayBuffer(), n = buf.byteLength, a = +m[1], b = m[2] ? Math.min(+m[2], n - 1) : n - 1;
  return new Response(buf.slice(a, b + 1), { status: 206, headers: { 'Content-Type': hit.headers.get('Content-Type') || 'video/webm', 'Content-Range': `bytes ${a}-${b}/${n}`, 'Content-Length': String(b - a + 1), 'Accept-Ranges': 'bytes' } });
}
self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  if (req.headers.has('range')) { e.respondWith(part(req)); return; }
  if (req.mode === 'navigate') {
    const net = fetch(req).then(res => put(req, res));
    e.respondWith(new Promise(done => {
      let over = false; const fall = () => caches.match('./index.html').then(r => { if (r) { over = true; done(r); } });
      const t = setTimeout(fall, 3000);
      net.then(r => { clearTimeout(t); if (!over) done(r); }).catch(() => { clearTimeout(t); if (!over) caches.match('./index.html').then(r => done(r || Response.error())); });
    }));
    return;
  }
  const v = url.searchParams.get('v');
  if (v && v !== VER) { e.respondWith(fetch(req).then(res => put(req, res)).catch(() => caches.match(req, { ignoreSearch: true }))); return; }
  e.respondWith(caches.match(req, { ignoreSearch: !!v }).then(hit => {
    if (hit && v) return hit;
    const net = fetch(new Request(req, { cache: 'no-cache' })).then(res => put(req, res)).catch(() => hit);
    if (hit) { e.waitUntil(net.catch(() => {})); return hit; }
    return net;
  }));
});

// Notifications envoyées par le serveur (rappels, RDV, paliers, série, équipe)
self.addEventListener('push', e => {
  let d = {}; try { d = e.data ? e.data.json() : {}; } catch (x) { d = { body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'Pulse Work', { body: d.body || '', icon: 'icons/pw-icon-192.png', badge: 'icons/pw-badge-96.png', tag: d.tag || undefined, renotify: !!d.tag, data: { url: d.url || '#home' }, vibrate: [60, 90, 60] }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const hash = (e.notification.data && e.notification.data.url) || '#home';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    const c = list.find(x => x.url.startsWith(self.registration.scope));
    if (c) { c.postMessage({ goto: hash }); return c.focus(); }
    return self.clients.openWindow(new URL('./' + hash, self.registration.scope).href);
  }));
});
