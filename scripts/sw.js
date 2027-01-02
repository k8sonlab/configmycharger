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

/** The caches of this copy of the site, oldest first. */
const versions = async () => (await caches.keys()).filter((name) => name.startsWith(PREFIX));

// One version's files are stored together, or not at all. A new version takes over at once. A tab may still be loading
// the one before it, so that one is kept until the next.
self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE)
    .then((cache) => cache.addAll(FILES.map((file) => new Request(file, { cache: 'reload' }))))
    .then(() => self.skipWaiting(), async (error) => {
      await caches.delete(CACHE);
      throw error;
    }));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(versions()
    .then((names) => Promise.all(names.filter((name) => name !== CACHE).slice(0, -1).map((name) => caches.delete(name))))
    .then(() => self.clients.claim()));
});

/**
 * The stored file for a request, whatever its query says. "/help" is help.html, as on the server. Pages come from this
 * version only. A script or style of the version before may still be asked for, and its name says which it is.
 */
async function stored(request) {
  const cache = await caches.open(CACHE);
  const url = new URL(request.url);
  url.search = '';
  const found = await cache.match(url.href);
  if (found) return found;
  if (request.mode === 'navigate') return cache.match(`${url.href}.html`);
  if (!url.href.startsWith(`${self.registration.scope}assets/`)) return undefined;
  for (const name of await versions()) {
    const older = await (await caches.open(name)).match(url.href);
    if (older) return older;
  }
  return undefined;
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

// Alerts (web/alerts.ts) are shown by the page. It asks which window it is, to have a tap bring it forward.
self.addEventListener('message', (event) => {
  if (event.data === 'who') event.ports[0]?.postMessage(event.source.id);
});

// A tap on an alert brings the window it came from forward, or another one if that is closed. None is loaded again.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  // Also windows this worker does not control yet, as on a first visit. Of the others, only this site's copy counts.
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((all) => {
    const pages = all.filter((p) => p.url.startsWith(self.registration.scope));
    const page = all.find((p) => p.id === event.notification.data) ?? pages.find((p) => p.url.includes('/manage')) ?? pages[0];
    return page ? page.focus() : self.clients.openWindow('./manage.html');
  }));
});

// A message pushed from the person's own bridge (web/push-test.ts), which arrives also while the app is closed. Every
// push has to show a notification.
self.addEventListener('push', (event) => {
  let alert = {};
  try { alert = event.data.json() ?? {}; } catch { /* shown with the words below */ }
  event.waitUntil(self.registration.showNotification(alert.title || 'Charger', {
    body: alert.body || '', tag: 'push', renotify: true, icon: './icons/icon-192.png',
  }));
});
