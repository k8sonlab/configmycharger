// The Help page has two tabs, Guide and Manual. The style sheet shows the one that holds the section in the address;
// the script marks that tab, counts it and fills the Manual's lists.

import './pwa.ts';
import './manual.ts';
import { setUpTheme } from './theme.ts';
import { countView } from './count.ts';

setUpTheme(document.getElementById('theme') as HTMLSelectElement);

const manual = document.getElementById('manual')!;
const tabs = document.querySelectorAll<HTMLAnchorElement>('.help .tabs a');

function markTab(): void {
  const section = document.getElementById(location.hash.slice(1));
  const shown = manual.contains(section) ? '#manual' : '#guide';
  for (const tab of tabs) {
    if (tab.hash === shown) tab.setAttribute('aria-current', 'true');
    else tab.removeAttribute('aria-current');
  }
  countView(shown === '#manual' ? '/manual' : '/help');
}

window.addEventListener('hashchange', markTab);
markTab();
