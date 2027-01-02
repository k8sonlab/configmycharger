// The site inside the Android app (android/, web/app.ts): the app's part is played here, with a bridge behind it.

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeCharger } from '../tests/fake-charger.ts';
import { SITE, end, startBrowser, stopBrowser, visit } from './harness.ts';

before(startBrowser);
after(stopBrowser);

test('in the app, Bluetooth, watching and saving go through the app', async () => {
  const v = await visit();
  const fake = new FakeCharger();
  await v.page.exposeFunction('chargerSend', async (report: number[]) => {
    await fake.send(Uint8Array.from(report));
    const replies = fake.replies.map((r) => [...r]);
    fake.drain();
    return replies;
  });
  await v.page.addInitScript(() => {
    type Page = { done(id: number, error: object | null, value?: string): void; value(uuid: string, data: string): void; disconnected(): void };
    const send = (window as unknown as { chargerSend(report: number[]): Promise<number[][]> }).chargerSend;
    const page = () => (window as unknown as { chargerApp: Page }).chargerApp;
    const log: string[] = [];
    const base64 = (bytes: number[]) => btoa(String.fromCharCode(...bytes));
    const native = {
      ble(message: string) {
        const { id, op, uuid, data } = JSON.parse(message) as { id: number; op: string; uuid?: string; data?: string };
        log.push(op);
        setTimeout(async () => {
          if (op === 'disconnect') return;
          page().done(id, null, op === 'choose' ? 'Bridge' : '');
          if (op !== 'write') return;
          const bytes = [...atob(data!)].map((c) => c.charCodeAt(0));
          if (uuid!.startsWith('6b1c0002')) page().value(uuid!, base64([...'ok'].map((c) => c.charCodeAt(0))));
          else if (bytes.length === 66) for (const reply of await send(bytes.slice(2))) page().value(uuid!, base64([bytes[0]!, bytes[1]!, ...reply]));
        });
      },
      watch(on: boolean) { log.push(`watch ${on}`); },
      notifies: () => false,
      alert(kind: string) { log.push(`alert ${kind}`); },
      save(name: string) {
        log.push(`save ${name.replace(/.*\./, '')}`);
        return true;
      },
    };
    Object.assign(window, { ChargerNative: native, appLog: log, unplugBridge: () => page().disconnected() });
  });
  await v.page.goto(`${SITE}/manage.html`);
  await v.page.getByRole('radio', { name: /Bluetooth/ }).or(v.page.getByRole('tab', { name: /Bluetooth/ })).first().click();
  await v.page.fill('#ble-password', 'secret');
  await v.page.click('#ble-connect');
  const log = () => v.page.evaluate(() => (window as unknown as { appLog: string[] }).appLog);
  await v.page.locator('#link-state').filter({ hasText: 'Last answer' }).waitFor();
  assert.deepEqual((await log()).slice(0, 2), ['choose', 'connect']);
  assert.ok((await log()).includes('watch true'), 'alerts are on in the app unless switched off');
  assert.match(await v.page.locator('#alerts-blocked').innerText(), /Notifications are off for this app/);
  await v.page.uncheck('#alerts-on');
  assert.equal((await log()).filter((l) => l.startsWith('watch')).at(-1), 'watch false');
  await v.page.check('#alerts-on');
  assert.ok(!(await log()).includes('alert finished'), 'switching alerts on sends no test alert in the app');
  await v.page.getByRole('button', { name: 'Read the memories' }).click();
  await v.page.click('#memories-tab'); // the read ends on Live
  await v.page.locator('.memories').waitFor();
  await v.page.dispatchEvent('#save-usb', 'click'); // in the menu
  assert.ok((await log()).includes('save json'));
  await v.page.evaluate(() => (window as unknown as { unplugBridge(): void }).unplugBridge());
  await v.page.waitForFunction(() => (window as unknown as { appLog: string[] }).appLog.includes('alert lost'));
  await v.page.waitForFunction(() => (window as unknown as { appLog: string[] }).appLog.filter((l) => l.startsWith('watch')).at(-1) === 'watch false');
  await end(v);
});
