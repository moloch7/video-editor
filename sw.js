// 離線快取：程式本體先抓網路最新版（每次都跟伺服器確認），抓不到才用快取
const C = 'vedit-v36';
const CORE = ['./', 'index.html', 'style.css', 'app.js', 'asr.js', 'export.js', 'render.js', 'analyze.js', 'cloud.js', 'nle.js', 'colormatch.js', 'fmt.js', 'vendor/mediabunny.min.mjs', 'icon-192.png', 'icon.svg', 'subcheck.js', 'manifest.webmanifest'];
self.addEventListener('install', e => { e.waitUntil(caches.open(C).then(c => c.addAll(CORE)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== C && k.startsWith('vedit-v')).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then(r => { if (r.ok) { const cp = r.clone(); caches.open(C).then(c => c.put(e.request, cp)); } return r; }).catch(() => caches.match(e.request)));
});
