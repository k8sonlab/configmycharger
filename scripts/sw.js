// The service worker of the site: it lets the installed app and visited pages open without a network.
// vite.config.ts writes this file into the build as sw.js, with the version and file list in place.
//
// Online, everything comes from the network, so a new release shows up as soon as a page is opened again. The stored
// copy is used only when the network fails or is too slow. No page is ever reloaded from here: a reload could lose
// unsaved edits or drop a connected charger.

// Caches belong to the whole address, so the name says which copy of the site on it this is.
const PREFIX = `site ${self.registration.scope} `;
const CACHE = PREFIX + '__VERSION__';
const FILES = __FILES__;
const PATIENCE_MS = 4000; // then a stored copy is better than waiting on a network that barely answers

// One version's files are stored together, or not at all. A new version takes over at once, which is safe because
// open pages have already loaded their scripts.
self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE)
    .then((cache) => cache.addAll(FILES.map((file) => new Request(file, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys()
    .then((names) => Promise.all(names.filter((name) => name.startsWith(PREFIX) && name !== CACHE).map((name) => caches.delete(name))))
    .then(() => self.clients.claim()));
});

/** The stored file for a request, whatever its query says. "/help" is help.html, as on the server. */
async function stored(request) {
  const cache = await caches.open(CACHE);
  const url = new URL(request.url);
  url.search = '';
  return (await cache.match(url.href)) ?? (request.mode === 'navigate' ? cache.match(`${url.href}.html`) : undefined);
}

/** The network's response once all of it has arrived, because a body can stall or break off after a good start. */
async function whole(response, copy) {
  if (response.status >= 500 || response.status === 404 || response.status === 410) return copy;
  if (!response.ok) return response;
  return new Response(await response.arrayBuffer(), response);
}

async function answer(event) {
  const copy = await stored(event.request);
  // Ask the server each time: the browser's own cache may hold a page from the release before.
  const network = fetch(event.request, { cache: 'no-cache' });
  if (!copy) return network;
  const late = new Promise((resolve) => setTimeout(resolve, PATIENCE_MS, copy));
  const fresh = network.then((response) => whole(response, copy)).catch(() => copy);
  event.waitUntil(fresh);
  return Promise.race([fresh, late]);
}

// Only the site's own files. The visit counter and a bridge on the own network are left alone.
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET' || !event.request.url.startsWith(self.registration.scope)) return;
  event.respondWith(answer(event));
});
