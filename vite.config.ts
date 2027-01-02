import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { manifest, writeServiceWorker } from './scripts/pwa.ts';

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };

/** "0.1.0" on main, "0.1.0-test-1a2b3c4" (short commit) on any other branch. Release builds pass APP_VERSION. */
function appVersion(): string {
  if (process.env['APP_VERSION']) return process.env['APP_VERSION'];
  const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  try {
    const branch = process.env['GITHUB_REF_NAME'] || git('rev-parse', '--abbrev-ref', 'HEAD');
    return branch === 'main' ? version : `${version}-test-${git('rev-parse', '--short=7', 'HEAD')}`;
  } catch {
    return version; // no git here, for example in a downloaded source zip
  }
}

const VERSION = appVersion();

/** The ESP32 release the download buttons point to: the newest one when the site is published (pages.yml). */
function esp32Version(): string {
  if (process.env['ESP32_VERSION']) return process.env['ESP32_VERSION'];
  const cmake = readFileSync(new URL('./esp32/CMakeLists.txt', import.meta.url), 'utf8');
  return /^set\(PROJECT_VER "([0-9.]+)"\)/m.exec(cmake)![1]!;
}

// The published page may load its own files, plus the visit counter's image on the pages that count (web/count.ts).
// connect-src 'none' and form-action 'none' stay, which backs up the "files are never uploaded" promise. Only the Manage page
// may open ws://, for a bridge on the own network (web/net.ts). From https, browsers allow that to no other addresses.
const csp = (images: string, connect: string) => `default-src 'none'; script-src 'self'; style-src 'self'; img-src ${images}; manifest-src 'self'; connect-src ${connect}; form-action 'none'; base-uri 'none'`;
const COUNTER = 'https://k8sonlab.goatcounter.com/count';

/** The name of the site, a placeholder until a domain is chosen. Pages write it as %SITE%. */
const SITE = 'Config My Charger';

/** The name of the ESP32 bridge. Pages write it as %BRIDGE%. */
const BRIDGE = 'Bridge My Charger';

/** The name of the page that works on a charger or its backup. Pages write it as %MANAGE%. */
const MANAGE = 'Manage charger';

const PAGES = [['./', 'Home'], ['./bridge.html', 'Bridge'], ['./downloads.html', 'Downloads'], ['./send.html', 'Send a file'], ['./help.html', 'Help']] as const;

/** The Node-RED function, shown on the Bridge page and offered as a file from web/public. */
const telegram = readFileSync(new URL('./web/public/telegram-function.js', import.meta.url), 'utf8').replace(/&/g, '&amp;').replace(/</g, '&lt;');

/** Light, dark or automatic, as three small icons. Radio buttons, so the keyboard and screen readers treat them as one choice. */
const THEMES = [
  ['light', 'Light', '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M19.1 4.9l-1.4 1.4M6.3 17.7l-1.4 1.4"/>'],
  ['dark', 'Dark', '<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z"/>'],
  ['auto', 'Automatic', '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>'],
] as const;

const themeSwitch = `<div id="theme" class="theme" role="radiogroup" aria-label="Light or dark mode">
${THEMES.map(([value, name, icon]) => `    <label title="${name}"><input type="radio" name="theme" value="${value}" aria-label="${name}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icon}</svg></label>`).join('\n')}
  </div>`;

/** The Android app's release on the site, set when one was published (pages.yml). Without it, nothing offers the app. */
const ANDROID = process.env['ANDROID_VERSION'] ?? '';
const android = (html: string) => html.replace(/<!--ANDROID-->([\s\S]*?)<!--\/ANDROID-->\n?/g, ANDROID ? '$1' : '').replaceAll('%ANDROID%', ANDROID);

/** The header that the plain pages share and the footer of every page. They write them as %HEADER% and %FOOTER%. */
function shared(html: string, path: string): string {
  const here = path.endsWith('/index.html') ? './' : `./${path.split('/').pop()}`;
  const links = PAGES.map(([href, name]) => `<a href="${href}"${href === here ? ' aria-current="page"' : ''}>${name}</a>`).join('\n    ');
  const nav = `<nav class="site" aria-label="Site">
    ${links}
  </nav>`;
  // Apart from the other pages and last in the header, so that it stands out.
  const manage = `<a class="button primary manage" href="./manage.html"${here === './manage.html' ? ' aria-current="page"' : ''}>%MANAGE%</a>`;
  const header = `<header class="top">
  <a class="brand home" href="./"><strong>%SITE%</strong></a>
  ${nav}
  <div class="end">
  ${themeSwitch}
  ${manage}
  </div>
</header>`;
  const footer = `<footer>
  <p><strong>%SITE%</strong> by K8sOnLab &copy; 2026 &middot; Independent, free and open-source project. <strong>Not affiliated with or endorsed by Junsi or iCharger.</strong> Use at your own risk.</p>
  <p><a href="https://github.com/k8sonlab/configmycharger" rel="noreferrer">Source code</a> &middot; AGPL-3.0 &middot; Version ${VERSION}</p>
</footer>`;
  return android(html).replace('%TELEGRAM%', () => telegram).replace('%HEADER%', header).replace('%NAV%', `${nav}\n  <div class="end">${manage}</div>`).replace('%THEME%', themeSwitch).replace('%FOOTER%', footer).replaceAll('%MANAGE%', MANAGE).replaceAll('%BRIDGE%', BRIDGE).replaceAll('%SITE%', SITE).replaceAll('%ESP32%', esp32Version());
}

export default defineConfig({
  plugins: [{
    name: 'shared',
    transformIndexHtml: { order: 'pre', handler: (html, { path }) => shared(html, path) },
  }, {
    name: 'csp',
    apply: 'build',
    transformIndexHtml: (_html, { path }) => {
      const content = csp(path.endsWith('capture.html') ? "'self'" : `'self' ${COUNTER}`, path.endsWith('manage.html') ? 'ws:' : "'none'");
      return [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content }, injectTo: 'head-prepend' }];
    },
  }, {
    name: 'pwa',
    apply: 'build',
    transformIndexHtml: () => [
      { tag: 'link', attrs: { rel: 'manifest', href: './manifest.webmanifest' }, injectTo: 'head' },
      { tag: 'link', attrs: { rel: 'apple-touch-icon', href: './icons/apple-touch-icon.png' }, injectTo: 'head' },
      { tag: 'meta', attrs: { name: 'theme-color', content: '#0b6e7f' }, injectTo: 'head' },
    ],
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'manifest.webmanifest', source: manifest(SITE) });
    },
    closeBundle: () => writeServiceWorker(fileURLToPath(new URL('./dist', import.meta.url))),
  }],
  root: 'web',
  base: './', // relative URLs, so the build works at any path (GitHub Pages, a sub-path, a container)
  define: { __APP_VERSION__: JSON.stringify(VERSION) },
  build: {
    outDir: '../dist', emptyOutDir: true, target: 'es2022', modulePreload: { polyfill: false },
    rolldownOptions: { input: ['index', 'manage', 'editor', 'manual', 'bridge', 'icharger2mqtt', 'downloads', 'help', 'send', 'capture', 'push-test'].map((page) => fileURLToPath(new URL(`./web/${page}.html`, import.meta.url))) },
  },
});
