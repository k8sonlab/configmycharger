// Stores the site for offline use and lets the browser offer it as an app (scripts/sw.js). The development server
// has no sw.js, and some browsers or settings refuse one: the page then works as before, only not offline.

navigator.serviceWorker?.register('./sw.js').catch(() => {});
