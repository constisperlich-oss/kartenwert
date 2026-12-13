// Service Worker: App-Dateien offline verfügbar machen. Preise/Kartendaten kommen immer frisch aus dem Netz.
const VERSION = 'kw-v1';
const SHELL = [
  './', 'index.html', 'styles.css', 'manifest.webmanifest',
  'js/app.js', 'js/api.js', 'js/pricing.js', 'js/store.js', 'js/util.js', 'js/ocr.js', 'js/recognize.js',
  'data/pokemon-names.json', 'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png',
];
const LAZY = [
  'vendor/tesseract/tesseract.min.js', 'vendor/tesseract/worker.min.js',
  'vendor/tesseract/tesseract-core-simd-lstm.wasm.js', 'vendor/tesseract/tesseract-core-lstm.wasm.js',
  'vendor/lang/deu.traineddata.gz', 'vendor/lang/eng.traineddata.gz',
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(VERSION).then(async (c) => {
      await c.addAll(SHELL);
      // große OCR-Dateien im Hintergrund nachladen (Fehler nicht fatal)
      c.addAll(LAZY).catch(() => {});
    }).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return; // APIs & Bilder direkt
  const isCode = /\.(js|css|html|webmanifest)$/.test(url.pathname) || url.pathname.endsWith('/');
  const isVendor = url.pathname.includes('/vendor/');
  if (isCode && !isVendor) {
    // Netzwerk zuerst (Updates), sonst Cache
    e.respondWith(
      fetch(e.request).then((r) => {
        if (r.ok) caches.open(VERSION).then((c) => c.put(e.request, r.clone()));
        return r;
      }).catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match('index.html')))
    );
  } else {
    // Cache zuerst (große, unveränderliche Dateien)
    e.respondWith(
      caches.match(e.request).then((hit) => hit || fetch(e.request).then((r) => {
        if (r.ok) caches.open(VERSION).then((c) => c.put(e.request, r.clone()));
        return r;
      }))
    );
  }
});
