// Guarda la app, las librerías y el modelo para que funcione sin conexión.
// Cambia VERSION al publicar cambios para que el iPhone descargue la nueva versión.
const VERSION = 'realzar-v11';
const SHELL = [
  './', 'index.html', 'mejorar/', 'mejorar/index.html', 'tdah/', 'tdah/index.html', 'js/tdah.js', 'manifest.webmanifest', 'css/app.css', 'js/home.js',
  'js/app.js', 'js/engine.js', 'js/filters.js', 'js/pipeline.js', 'js/image.js', 'js/video.js', 'js/store.js',
  'icons/icon-192.png', 'icons/apple-touch-icon.png',
];
// Archivos grandes: se guardan la primera vez que se usan.
const HEAVY = ['lib/', 'models/'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) {
      // Las librerías y el modelo se conservan entre versiones si no cambian de nombre.
      if (k !== VERSION && k !== 'realzar-heavy') await caches.delete(k);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  const heavy = HEAVY.some((p) => url.pathname.includes('/' + p));
  if (heavy) {
    // Primero caché (son archivos grandes y versionados por nombre).
    e.respondWith((async () => {
      const cache = await caches.open('realzar-heavy');
      const hit = await cache.match(e.request);
      if (hit) return hit;
      const res = await fetch(e.request);
      if (res.ok) cache.put(e.request, res.clone());
      return res;
    })());
    return;
  }
  // Interfaz: primero red (para recibir mejoras), si no hay conexión, caché.
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    try {
      const res = await fetch(e.request);
      if (res.ok) cache.put(e.request, res.clone());
      return res;
    } catch {
      return (await cache.match(e.request)) || (await cache.match('index.html'));
    }
  })());
});

// Al tocar el aviso de "listo", abrir la app.
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (all.length) return all[0].focus();
    return self.clients.openWindow('./mejorar/');
  })());
});
