// The plain pages (home, guide, ESP32 bridge, downloads) only need the theme switch and the visit count.

import './pwa.ts';
import { setUpTheme } from './theme.ts';
import { countView } from './count.ts';

const page = location.pathname.split('/').pop()?.replace(/(index)?(\.html)?$/, '') || 'home';

// The Manage page used to be at the top address, so bookmarks such as /#dx8/memories go on to it.
if (page === 'home' && (/^#(\w+\/)?(memories|setup|live)$/.test(location.hash) || ['trial', 'amps'].some((key) => new URLSearchParams(location.search).has(key)))) location.replace(`./manage.html${location.search}${location.hash}`);
else {
  setUpTheme(document.getElementById('theme')!);
  countView(`/${page}`);
  // The Android app is not offered openly yet: its part of the Bridge page shows only at bridge.html?app.
  const app = document.getElementById('android');
  if (app && new URLSearchParams(location.search).has('app')) app.hidden = false;
}
