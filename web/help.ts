// The Help page has a tab for each subject. The style sheet shows the one that holds the section in the address;
// the script marks that tab, counts it and fills the Manual's lists.

import './pwa.ts';
import './manual.ts';
import { setUpTheme } from './theme.ts';
import { countView } from './count.ts';

setUpTheme(document.getElementById('theme') as HTMLSelectElement);

const tabs = document.querySelectorAll<HTMLAnchorElement>('.help .tabs a');

/** The id the address names, decoded as the browser does it to find the section. */
function named(): string {
  const id = location.hash.slice(1);
  try { return decodeURIComponent(id); } catch { return id; } // a stray % names nothing
}

function markTab(): void {
  const section = document.getElementById(named());
  const shown = `#${section?.closest('.help-tab')?.id ?? 'manual'}`;
  for (const tab of tabs) {
    if (tab.hash === shown) tab.setAttribute('aria-current', 'true');
    else tab.removeAttribute('aria-current');
  }
  countView(shown === '#manual' ? '/manual' : '/help');
}

window.addEventListener('hashchange', markTab);
markTab();
