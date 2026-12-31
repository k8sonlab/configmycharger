// The installed app and offline use: the built site behind a real server on this computer, which a test can take down.
// The other site tests block the service worker, because its requests would pass by their routes.

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname } from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright';
import { plugIn } from './harness.ts';

const DIST = fileURLToPath(new URL('../dist', import.meta.url));
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webmanifest': 'application/manifest+json' };

let browser: Browser;
let server: Server;
let site: string;
let network: 'up' | 'down' | 'stalled' | 'half' | 'cut' = 'up'; // half: a file starts and never ends; cut: it breaks off
const changed = new Map<string, string>(); // files of a later release
const gone = new Set<string>(); // files a later release no longer has
let cacheControl = '';

before(async () => {
  assert.ok(existsSync(`${DIST}/sw.js`), 'Build the site first: npm run test:site does it');
  server = createServer((request, response) => {
    if (network === 'down') return void request.socket.destroy();
    if (network === 'stalled') return; // never answered
    const path = new URL(request.url!, 'http://localhost').pathname.slice(1) || 'index.html';
    const file = `${DIST}/${path}`;
    if (gone.has(path) || (!changed.has(path) && !existsSync(file))) return void response.writeHead(404).end();
    response.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream', 'cache-control': cacheControl });
    if (network === 'half') return void response.write('<!DOCTYPE html>');
    if (network === 'cut') return void response.write('<!DOCTYPE html>', () => request.socket.destroy());
    response.end(changed.get(path) ?? readFileSync(file));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  site = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch();
});

after(async () => {
  await browser.close();
  server.closeAllConnections();
  server.close();
});

beforeEach(() => {
  network = 'up';
  changed.clear();
  gone.clear();
  cacheControl = 'max-age=600'; // as GitHub Pages does
});

/** Opens a page, the first of a new visitor, and waits until the site is stored. */
async function installed(path: string): Promise<{ page: Page; problems: string[] }> {
  const context = await browser.newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(e.message));
  await page.goto(`${site}${path}`);
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) await new Promise((resolve) => navigator.serviceWorker.addEventListener('controllerchange', resolve));
  });
  return { page, problems };
}

const storedVersions = (page: Page) => page.evaluate(() => caches.keys());

describe('install and offline', () => {
  test('the browser finds nothing that stops it installing the site', async () => {
    const { page } = await installed('/');
    const session = await page.context().newCDPSession(page);
    const { installabilityErrors } = await session.send('Page.getInstallabilityErrors');
    // A test browser's profile counts as private browsing, which is not the site's doing.
    assert.deepEqual(installabilityErrors.map((e) => e.errorId).filter((id) => id !== 'in-incognito'), []);
    const { errors } = await session.send('Page.getAppManifest');
    assert.deepEqual(errors, []);
    await page.context().close();
  });

  test('after one visit, the pages and the editor open without a network', async () => {
    const { page, problems } = await installed('/');
    network = 'down';
    for (const path of ['/manage.html', '/help.html', '/help', '/editor.html', '/manual.html', '/bridge.html', '/downloads.html', '/']) {
      const response = await page.goto(`${site}${path}`);
      assert.equal(response?.status(), 200, path);
    }
    await page.goto(`${site}/manage.html?trial`);
    await page.getByRole('button', { name: 'Try it with DX8 defaults' }).click();
    await page.locator('#app .editor').waitFor();
    await page.goto(`${site}/help.html`);
    assert.ok(await page.locator('img').first().evaluate(async (img: HTMLImageElement) => { img.loading = 'eager'; await img.decode(); return img.naturalWidth > 0; }));
    assert.deepEqual(problems, []);
    await page.context().close();
  });

  test('an alert is shown by the worker, and remembers the window it came from', async () => {
    // The headless shell shows no notifications, so this one takes the full Chromium.
    const full = await chromium.launch({ channel: 'chromium' });
    try {
      const context = await full.newContext({ permissions: ['notifications'] });
      const page = await context.newPage();
      page.setDefaultTimeout(10_000);
      const problems: string[] = [];
      page.on('pageerror', (e) => problems.push(e.message));
      await page.goto(`${site}/help.html`);
      await page.evaluate(() => navigator.serviceWorker.ready);
      await plugIn(page);
      await page.goto(`${site}/manage.html`);
      await page.click('#connect');
      await page.check('#alerts-on');
      const { title, from, tag } = await page.evaluate(async () => {
        const worker = await navigator.serviceWorker.ready;
        for (let i = 0; i < 100; i++) {
          const [first] = await worker.getNotifications();
          if (first) return { title: first.title, from: first.data as unknown, tag: first.tag };
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        return { title: `none shown, permission ${Notification.permission}`, from: null, tag: '' };
      });
      assert.equal(title, 'Alerts are on');
      assert.ok(typeof from === 'string' && from.length > 0);
      assert.equal(tag, `${from} alerts-on`);
      assert.deepEqual(problems, []);
    } finally {
      await full.close();
    }
  });

  test('a network that does not answer does not keep a stored page waiting', async () => {
    const { page } = await installed('/manage.html');
    network = 'stalled';
    await page.reload({ timeout: 30_000 });
    await page.getByRole('button', { name: 'Try it with DX8 defaults' }).waitFor();
    await page.context().close();
  });

  for (const [what, how] of [['stops arriving', 'half'], ['breaks off', 'cut']] as const) {
    test(`a page that ${what} halfway is taken from the stored copy`, async () => {
      const { page } = await installed('/manage.html');
      network = how;
      await page.reload({ timeout: 30_000 });
      await page.getByRole('button', { name: 'Try it with DX8 defaults' }).waitFor();
      await page.context().close();
    });
  }

  test('the browser\u2019s own cache does not keep an old page on screen', async () => {
    const { page } = await installed('/');
    await page.reload();
    changed.set('index.html', readFileSync(`${DIST}/index.html`, 'utf8').replace('big screen', 'bigger screen'));
    await page.goto(`${site}/help.html`);
    await page.goto(`${site}/`);
    assert.match(await page.locator('h1').innerText(), /bigger screen/);
    await page.context().close();
  });

  test('a stored page still has its scripts after the server has dropped them', async () => {
    cacheControl = 'no-store'; // or the browser's own cache would still have them
    const { page, problems } = await installed('/manage.html');
    for (const [, path] of readFileSync(`${DIST}/manage.html`, 'utf8').matchAll(/(?:src|href)="\.\/(assets\/[^"]+)"/g)) gone.add(path!);
    assert.ok(gone.size > 0);
    await page.reload();
    await page.getByRole('button', { name: 'Try it with DX8 defaults' }).click();
    await page.locator('#app .editor').waitFor();
    assert.deepEqual(problems, []);
    await page.context().close();
  });

  test('a tab still loading the release before gets its files after the next one has taken over', async () => {
    cacheControl = 'no-store';
    const { page } = await installed('/manage.html');
    const [first] = await storedVersions(page);
    const sheet = /href="\.\/(assets\/[^"]+\.css)"/.exec(readFileSync(`${DIST}/manage.html`, 'utf8'))![1]!;
    gone.add(sheet);
    /** Puts out a release without that style sheet and waits for its worker to take over. */
    const release = async (name: string) => {
      changed.set('sw.js', readFileSync(`${DIST}/sw.js`, 'utf8').replace(/PREFIX \+ '[0-9a-f]+'/, `PREFIX + '${name}'`).replace(`,"./${sheet}"`, ''));
      await page.evaluate(async () => {
        const taken = new Promise((resolve) => navigator.serviceWorker.addEventListener('controllerchange', resolve));
        await (await navigator.serviceWorker.ready).update();
        await taken;
      });
      await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
    };
    // Asked for as a page asks, since the site's policy keeps its scripts from fetching anything themselves.
    let asked = 0;
    const loads = () => page.evaluate((href) => new Promise<boolean>((resolve) => {
      const link = Object.assign(document.createElement('link'), { rel: 'stylesheet', href, onload: () => resolve(true), onerror: () => resolve(false) });
      document.head.append(link);
    }), `./${sheet}?${++asked}`);
    await release('second');
    assert.equal(await loads(), true);
    await release('third'); // only the one release before is kept
    assert.ok(!(await storedVersions(page)).includes(first!));
    assert.equal(await loads(), false);
    await page.context().close();
  });

  test('a new release shows when a page is opened again, and never reloads an open one', async () => {
    const { page } = await installed('/');
    const before = await storedVersions(page);
    await page.evaluate(() => Object.assign(window, { stillOpen: true }));
    changed.set('index.html', readFileSync(`${DIST}/index.html`, 'utf8').replace('big screen', 'bigger screen'));
    changed.set('sw.js', readFileSync(`${DIST}/sw.js`, 'utf8').replace(/PREFIX \+ '[0-9a-f]+'/, "PREFIX + 'later'"));
    const later = `site ${site}/ later`;
    // The cache of another copy of the site on the same address, which is not this one's to delete.
    await page.evaluate((name) => caches.open(name), `site ${site}/other/ 1`);
    await page.evaluate(async () => {
      const taken = new Promise((resolve) => navigator.serviceWorker.addEventListener('controllerchange', resolve));
      await (await navigator.serviceWorker.ready).update();
      await taken;
    });
    // The release before is kept, for a tab that was still loading it.
    const expected = [`site ${site}/other/ 1`, ...before, later].sort().join();
    for (let tries = 0; (await storedVersions(page)).sort().join() !== expected && tries < 50; tries++) await page.waitForTimeout(100);
    assert.equal((await storedVersions(page)).sort().join(), expected);
    assert.ok(!before.includes(later));
    assert.equal(await page.evaluate(() => 'stillOpen' in window), true);
    await page.reload();
    assert.match(await page.locator('h1').innerText(), /bigger screen/);
    network = 'down';
    await page.reload();
    assert.match(await page.locator('h1').innerText(), /bigger screen/);
    await page.context().close();
  });
});
