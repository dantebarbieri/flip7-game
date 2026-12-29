// Part of the service worker. Versions from before party links do not know
// /party/ and show the home page instead, and their worker would keep serving
// them until someone agrees to an update. So the first worker that knows party
// links replaces such a one at once, and opens the links that got lost again.
// Later updates wait to be asked, as before.
const KNOWS_PARTIES = 'knows-parties';
const OLD_ASSETS = 'old-assets';

async function replaceOldWorker() {
  if (!self.registration.active || (await caches.has(KNOWS_PARTIES))) return;
  // Pages that are open may still load parts of the old version.
  const kept = await caches.open(OLD_ASSETS);
  for (const name of await caches.keys()) {
    if (!name.includes('precache')) continue;
    const cache = await caches.open(name);
    for (const request of await cache.keys()) {
      if (new URL(request.url).pathname.startsWith('/assets/')) await kept.put(request, await cache.match(request));
    }
  }
  await self.skipWaiting();
}

async function reopenLostLinks() {
  if (await caches.has(KNOWS_PARTIES)) {
    await caches.delete(OLD_ASSETS);
    return;
  }
  await caches.open(KNOWS_PARTIES);
  for (const client of await self.clients.matchAll({ type: 'window', includeUncontrolled: true })) {
    // The address a page was opened with, whatever it shows by now. Not awaited:
    // the page cannot load before this worker is active.
    if (new URL(client.url).pathname.startsWith('/party/')) client.navigate(client.url).catch(() => {});
  }
}

self.addEventListener('install', (event) => event.waitUntil(replaceOldWorker()));
self.addEventListener('activate', (event) => event.waitUntil(reopenLostLinks()));
self.addEventListener('fetch', (event) => {
  const { origin, pathname } = new URL(event.request.url);
  if (origin !== self.location.origin || !pathname.startsWith('/assets/')) return;
  event.respondWith(caches.match(event.request, { ignoreVary: true }).then((found) => found ?? fetch(event.request)));
});
