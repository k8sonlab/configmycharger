// Runs the built site (dist/) in Chromium. The files are served from disk under the published address, so no server
// or network is needed, the visit counter acts as it does for real, and every other request can be caught.

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext, type BrowserContextOptions, type Page } from 'playwright';
import { FakeCharger } from '../tests/fake-charger.ts';

export const SITE = 'https://configmycharger.app';
const COUNTER = 'https://k8sonlab.goatcounter.com/count';
const DIST = fileURLToPath(new URL('../dist', import.meta.url));
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };

export interface Visit {
  context: BrowserContext;
  page: Page;
  counted: URLSearchParams[]; // what the visit counter was sent
  problems: string[]; // script errors, console errors, missing files and requests that leave the site
}

let browser: Browser;

export async function startBrowser(): Promise<void> {
  assert.ok(existsSync(`${DIST}/manage.html`), 'Build the site first: npm run test:site does it');
  browser = await chromium.launch();
}

export const stopBrowser = () => browser.close();

export async function visit(options: BrowserContextOptions = {}): Promise<Visit> {
  // Blocked unless a test asks: a service worker's requests pass by the route below. offline.test.ts covers it.
  const context = await browser.newContext({ serviceWorkers: 'block', ...options });
  const counted: URLSearchParams[] = [];
  const problems: string[] = [];
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.href.startsWith(`${COUNTER}?`)) {
      counted.push(url.searchParams);
      return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg"/>' });
    }
    if (url.origin !== SITE) {
      problems.push(`request that leaves the site: ${url.href}`);
      return route.abort();
    }
    const file = DIST + (url.pathname.endsWith('/') ? `${url.pathname}index.html` : url.pathname);
    if (!existsSync(file)) {
      problems.push(`missing file: ${url.pathname}`);
      return route.fulfill({ status: 404, body: 'not found' });
    }
    return route.fulfill({ contentType: TYPES[extname(file)] ?? 'application/octet-stream', body: readFileSync(file) });
  });
  context.on('page', (page) => watch(page, problems));
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  return { context, page, counted, problems };
}

function watch(page: Page, problems: string[]): void {
  page.on('pageerror', (e) => problems.push(`script error: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`console: ${m.text()}`); });
}

/** Ends a visit. It fails the test if anything on the way was wrong. */
export async function end(v: Visit): Promise<void> {
  await v.context.close();
  assert.deepEqual(v.problems, []);
}

/** A file to hand to a file input. */
export const upload = (name: string, data: Uint8Array | string) => ({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(data) });

/** Clicks what starts a download and returns the file's name and bytes. */
export async function downloaded(page: Page, click: () => Promise<void>): Promise<{ name: string; bytes: Uint8Array }> {
  const [download] = await Promise.all([page.waitForEvent('download'), click()]);
  return { name: download.suggestedFilename(), bytes: Uint8Array.from(readFileSync(await download.path())) };
}

/**
 * Puts a FakeCharger behind the browser's WebHID, so that the page talks to it through its own USB code.
 * Call before the page is opened. `unplug` pulls the cable.
 */
export async function plugIn(page: Page, fake = new FakeCharger()): Promise<{ fake: FakeCharger; unplug: () => Promise<void> }> {
  await page.exposeFunction('chargerSend', async (report: number[]) => {
    await fake.send(Uint8Array.from(report));
    const replies = fake.replies.map((r) => [...r]);
    fake.drain();
    return replies;
  });
  await page.addInitScript(() => {
    const send = (window as unknown as { chargerSend(report: number[]): Promise<number[][]> }).chargerSend;
    const hid = new EventTarget();
    const device = Object.assign(new EventTarget(), {
      opened: false,
      collections: [{ outputReports: [{ reportId: 0 }] }],
      async open() { device.opened = true; },
      async close() { device.opened = false; },
      async sendReport(_id: number, data: Uint8Array) {
        for (const reply of await send([...data])) {
          device.dispatchEvent(Object.assign(new Event('inputreport'), { data: new DataView(Uint8Array.from(reply).buffer) }));
        }
      },
    });
    Object.defineProperty(navigator, 'hid', { configurable: true, value: Object.assign(hid, { requestDevice: async () => [device] }) });
    Object.assign(window, { unplugCharger: () => hid.dispatchEvent(Object.assign(new Event('disconnect'), { device })) });
  });
  return { fake, unplug: () => page.evaluate(() => (window as unknown as { unplugCharger(): void }).unplugCharger()) };
}
