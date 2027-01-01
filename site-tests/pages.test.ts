import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SITE, end, startBrowser, stopBrowser, visit } from './harness.ts';

/** Old addresses, which only send visitors on. */
const MOVED = ['editor.html', 'icharger2mqtt.html', 'manual.html'];

/** Every page of web/, so that a new one is checked without being listed here. */
const PAGES = readdirSync(new URL('../web', import.meta.url)).filter((f) => f.endsWith('.html') && !MOVED.includes(f)).sort();
const WITH_SITE_HEADER = ['index.html', 'help.html', 'bridge.html', 'downloads.html', 'send.html'];

before(startBrowser);
after(stopBrowser);

describe('every page', () => {
  for (const name of PAGES) {
    test(`${name} loads cleanly, fits a phone and a computer, and its links lead somewhere`, async () => {
      const v = await visit();
      const { page } = v;
      await page.goto(`${SITE}/${name}`);
      assert.match(await page.title(), /\S/);
      assert.doesNotMatch(await page.content(), /%[A-Z]+%/, 'a placeholder was not filled in');
      const found = await page.evaluate(() => ({
        lang: document.documentElement.lang,
        h1: [...document.querySelectorAll('h1')].filter((h) => h.checkVisibility()).length,
        ids: [...document.querySelectorAll('[id]')].map((e) => e.id),
        noAlt: [...document.images].filter((i) => !i.hasAttribute('alt')).map((i) => i.src),
        broken: [...document.images].filter((i) => i.complete && !i.naturalWidth).map((i) => i.src),
        links: [...document.querySelectorAll<HTMLAnchorElement>('a[href]')].map((a) => a.href),
        newTabs: [...document.querySelectorAll('a[target="_blank"]')].filter((a) => !/noopener|noreferrer/.test(a.getAttribute('rel') ?? '')).map((a) => a.outerHTML),
        csp: document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? '',
        footer: document.querySelector('footer')?.textContent ?? '',
      }));
      assert.equal(found.lang, 'en');
      assert.equal(found.h1, 1, 'one main heading');
      assert.deepEqual(found.ids.filter((id, i) => found.ids.indexOf(id) !== i), [], 'ids used twice');
      assert.deepEqual(found.noAlt, []);
      // Only the editor may open a connection: ws:// to a bridge on the own network.
      assert.match(found.csp, name === 'manage.html' ? /default-src 'none'.*connect-src ws:; form-action 'none'/ : /default-src 'none'.*connect-src 'none'; form-action 'none'/);
      assert.match(found.footer, /[Nn]ot affiliated/);
      assert.match(found.footer, /AGPL-3\.0/);
      assert.match(found.footer, /Version \d+\.\d+\.\d+/);
      assert.deepEqual(found.newTabs, [], 'a link to a new tab can reach back to this one');

      // Images further down load only when scrolled to, so ask for all of them.
      await page.evaluate(() => Promise.all([...document.images].map((i) => { i.loading = 'eager'; return i.decode(); })));
      assert.deepEqual(found.broken, []);

      for (const width of [360, 1280]) {
        await page.setViewportSize({ width, height: 800 });
        const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        assert.equal(over, 0, `scrolls sideways at ${width} px`);
      }

      for (const href of new Set(found.links)) {
        const url = new URL(href);
        if (url.origin !== SITE) {
          assert.equal(url.protocol, 'https:', href);
          continue;
        }
        const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
        assert.ok(PAGES.includes(file) || file === 'telegram-function.js', `${href} is no page of the site`); // the one file offered for download
        if (url.hash) {
          const html = readFileSync(fileURLToPath(new URL(`../dist/${file}`, import.meta.url)), 'utf8');
          assert.ok(html.includes(`id="${url.hash.slice(1)}"`), `${href} has no such section`);
        }
      }
      await end(v);
    });
  }

  test('the plain pages share the menu, which marks the page shown', async () => {
    const v = await visit();
    for (const name of WITH_SITE_HEADER) {
      await v.page.goto(`${SITE}/${name}`);
      const current = v.page.locator('nav.site a[aria-current="page"]');
      assert.equal(await current.count(), 1, name);
      assert.equal(await current.evaluate((a: HTMLAnchorElement) => new URL(a.href).pathname), name === 'index.html' ? '/' : `/${name}`);
    }
    await end(v);
  });

  test('every page has the same footer', async () => {
    const v = await visit();
    const footers = new Map<string, string>();
    for (const name of PAGES) {
      await v.page.goto(`${SITE}/${name}`);
      footers.set(name, await v.page.locator('footer').innerHTML());
    }
    for (const [name, footer] of footers) assert.equal(footer, footers.get('index.html'), name);
    await end(v);
  });

  test('every page leads to the Manage page with a button that is in view on a phone', async () => {
    const v = await visit({ viewport: { width: 360, height: 700 } });
    for (const name of [...WITH_SITE_HEADER, 'manage.html']) {
      await v.page.goto(`${SITE}/${name}`);
      const button = v.page.locator('header a.button.manage');
      assert.equal(await button.getAttribute('href'), './manage.html', name);
      assert.equal(await button.evaluate((a) => { const r = a.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; }), true, name);
    }
    await end(v);
  });

  test('the manual lists the settings of the chosen charger and battery type', async () => {
    const v = await visit();
    await v.page.goto(`${SITE}/help.html#settings`);
    const shown = () => v.page.locator('#reference').innerText();
    assert.match(await shown(), /LiPo on the DX8[\s\S]*Channel mode/);
    await v.page.selectOption('#battery', 'NiMH');
    assert.match(await shown(), /Trickle charge/);
    await v.page.selectOption('#charger', 'S6');
    assert.equal(await v.page.inputValue('#battery'), 'NiMH', 'the type is kept');
    assert.doesNotMatch(await shown(), /Channel mode/);
    await v.page.selectOption('#battery', 'LTO');
    await v.page.selectOption('#charger', '406DUO');
    assert.equal(await v.page.locator('#battery option', { hasText: 'LTO' }).count(), 0);
    assert.match(await shown(), /LiPo on the 406 Duo/);
    const setup = () => v.page.locator('#setup-reference').innerText();
    assert.match(await setup(), /Fan on temperature/);
    await v.page.selectOption('#setup-charger', 'S6');
    assert.match(await setup(), /The charger[\s\S]*Balance current|Balance current/);
    await end(v);
  });

  test('the theme is kept from page to page', async () => {
    const v = await visit();
    const theme = () => v.page.evaluate(() => document.documentElement.dataset.theme ?? null);
    await v.page.goto(`${SITE}/`);
    assert.equal(await theme(), null);
    await v.page.check('#theme input[value=dark]');
    assert.equal(await theme(), 'dark');
    for (const name of ['help.html', 'manage.html']) {
      await v.page.goto(`${SITE}/${name}`);
      assert.equal(await v.page.locator('#theme input:checked').getAttribute('value'), 'dark', name);
      assert.equal(await theme(), 'dark', name);
    }
    await v.page.click('#menu-button');
    await v.page.check('#theme input[value=auto]');
    assert.equal(await theme(), null);
    await end(v);
  });

  test('bookmarks of the editor at its old address still open it', async () => {
    const v = await visit();
    for (const [from, to] of [['/#dx8/memories', '/manage.html'], ['/#setup', '/manage.html'], ['/?amps', '/manage.html?amps'], ['/editor.html', '/manage.html'], ['/editor.html?amps#dx8/live', '/manage.html?amps']] as const) {
      await v.page.goto('about:blank');
      await v.page.goto(SITE + from);
      await v.page.waitForURL((url) => url.href.startsWith(SITE + to));
      await v.page.locator('#file').waitFor({ state: 'attached' });
    }
    await v.page.goto(`${SITE}/#voltages`);
    assert.equal(new URL(v.page.url()).pathname, '/', 'another anchor stays on the home page');
    await end(v);
  });

  test('the editor and the capture page stay empty inside a frame', async () => {
    const v = await visit();
    const other = 'https://other.example/';
    let framed = '';
    await v.context.route(`${other}**`, (route) => route.fulfill({ contentType: 'text/html', body: `<!DOCTYPE html><iframe src="${framed}"></iframe>` }));
    for (const name of ['manage.html', 'capture.html']) {
      framed = `${SITE}/${name}`;
      await v.page.goto(other);
      const inner = v.page.frames().find((f) => f !== v.page.mainFrame())!;
      await inner.waitForURL(framed);
      await inner.waitForFunction(() => document.body?.childElementCount === 0);
    }
    assert.ok(v.problems.every((p) => p.includes('does not work inside a frame')), v.problems.join('\n'));
    v.problems.length = 0;
    await end(v);
  });
});

describe('the old address of the Bridge page', () => {
  test('goes on to the new one, at the same section', async () => {
    const v = await visit();
    await v.page.goto(`${SITE}/icharger2mqtt.html#telegram`);
    await v.page.waitForURL(`${SITE}/bridge.html#telegram`);
    await end(v);
  });
});

describe('the Help page', () => {
  test('shows one tab at a time, the one with the section in the address', async () => {
    const v = await visit({ viewport: { width: 360, height: 700 } });
    const { page } = v;
    // The tab is marked when the page hears of the new address, a moment after a click or a step back.
    const marked = (name: string) => page.locator('.tabs a[aria-current]', { hasText: name }).waitFor();
    const shown = async () => ({
      guide: await page.locator('#guide').isVisible(),
      manual: await page.locator('#manual').isVisible(),
      tab: await page.locator('.tabs a[aria-current]').innerText(),
    });
    const guide = { guide: true, manual: false, tab: 'Using Manage charger' };
    const manual = { guide: false, manual: true, tab: 'Manual' };

    await page.goto(`${SITE}/help.html`);
    assert.deepEqual(await shown(), manual);
    await page.click('.tabs >> text=Using Manage charger');
    await marked(guide.tab);
    assert.deepEqual(await shown(), guide);
    assert.ok(await page.locator('.tabs').evaluate((t) => t.getBoundingClientRect().top >= 0), 'the tabs stay in view');
    await page.goBack();
    await marked(manual.tab);
    assert.deepEqual(await shown(), manual);

    for (const [name, id] of [['Bridge', '#bridge'], ['Web app', '#webapp']] as const) {
      await page.click(`.tabs >> text=${name}`);
      await marked(name);
      assert.equal(await page.locator(id).isVisible(), true, name);
      assert.equal(await page.locator('.help-tab:visible').count(), 1, name);
    }

    for (const [address, expected, section] of [['help.html#usb', guide, '#usb'], ['help.html#setup', manual, '#setup'], ['help.html#%75sb', guide, '#usb']] as const) {
      await page.goto('about:blank');
      await page.goto(`${SITE}/${address}`);
      assert.deepEqual(await shown(), expected, address);
      await page.waitForFunction((id) => Math.abs(document.querySelector(id)!.getBoundingClientRect().top) < 100, section);
    }
    await end(v);
  });

  test('is where the old address of the Manual goes, at the same section', async () => {
    const v = await visit();
    for (const [from, to] of [['manual.html', 'help.html#manual'], ['manual.html#types', 'help.html#types']]) {
      await v.page.goto('about:blank');
      await v.page.goto(`${SITE}/${from}`);
      await v.page.waitForURL(`${SITE}/${to}`);
      await v.page.locator('#types').waitFor();
    }
    await end(v);
  });
});

describe('visit counter', () => {
  test('counts each view once, with only its name and the site the visitor came from', async () => {
    const v = await visit();
    await v.page.goto(`${SITE}/help.html?q=private#usb`, { referer: 'https://forum.example/thread/42?user=someone' });
    await v.page.waitForLoadState('networkidle');
    assert.deepEqual(v.counted.map((q) => [...q.keys()].sort()), [['p', 'r', 'rnd']]);
    assert.equal(v.counted[0]!.get('p'), '/help');
    assert.equal(v.counted[0]!.get('r'), 'https://forum.example');

    v.counted.length = 0;
    for (const name of ['', 'help.html', 'bridge.html', 'downloads.html']) {
      await v.page.goto(`${SITE}/${name}`);
      await v.page.waitForLoadState('networkidle');
    }
    assert.deepEqual(v.counted.map((q) => q.get('p')), ['/home', '/manual', '/bridge', '/downloads']);
    await end(v);
  });

  test('is not sent from the capture page', async () => {
    const v = await visit();
    await v.page.goto(`${SITE}/capture.html`);
    await v.page.waitForLoadState('networkidle');
    assert.deepEqual(v.counted, []);
    await end(v);
  });
});
