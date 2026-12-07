const cacheName = 'stage-inventory-shell-v1';

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const shell = await fetch('/', { cache: 'reload' });
    if (!shell.ok) throw new Error('Die App-Oberfläche konnte nicht gespeichert werden.');
    const html = await shell.clone().text();
    const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((match) => match[1]);
    const cache = await caches.open(cacheName);
    await cache.addAll(['/stage.svg', ...assets]);
    await cache.put('/', shell);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key.startsWith('stage-inventory-shell-') && key !== cacheName).map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  if (event.request.mode === 'navigate' && url.pathname === '/') {
    event.respondWith((async () => {
      const cache = await caches.open(cacheName);
      try {
        const response = await fetch(event.request);
        if (response.ok) {
          const html = await response.clone().text();
          const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((match) => match[1]);
          await cache.addAll(assets);
          await cache.put('/', response.clone());
        }
        return response;
      } catch {
        return await cache.match('/') ?? Response.error();
      }
    })());
  } else if (url.pathname.startsWith('/assets/') || url.pathname === '/stage.svg') {
    event.respondWith((async () => {
      const cache = await caches.open(cacheName);
      const stored = await cache.match(event.request);
      if (stored) return stored;
      const response = await fetch(event.request);
      if (response.ok) await cache.put(event.request, response.clone());
      return response;
    })());
  }
});
