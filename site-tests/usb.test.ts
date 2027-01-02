// The USB side of the site, against the FakeCharger of the core tests: the page's own WebHID code, live view and writing.

import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { RECORDS_OFFSET, RECORD_SIZE, getField, parseBak, setField } from '../src/core/bak.ts';
import { FIELD_BY_KEY } from '../src/core/fields.ts';
import { importSnapshot, snapshotToBak } from '../src/core/usb.ts';
import { FakeCharger, s6 } from '../tests/fake-charger.ts';
import { SITE, downloaded, end, plugIn, startBrowser, stopBrowser, upload, visit, type Visit } from './harness.ts';

before(startBrowser);
after(stopBrowser);

async function connect(fake = new FakeCharger()): Promise<Visit & { fake: FakeCharger; unplug: () => Promise<void> }> {
  const v = await visit();
  const usb = await plugIn(v.page, fake);
  await v.page.goto(`${SITE}/manage.html`);
  await v.page.click('#connect');
  return { ...v, ...usb };
}

/** Connects, reads the memories and opens the one that is not built in. */
async function read(fake = new FakeCharger()) {
  const v = await connect(fake);
  await v.page.click('#read-memories');
  await v.page.click('#memories-tab');
  await v.page.locator('.memories button.pick', { has: v.page.getByText('LiPo_test', { exact: true }) }).click();
  return v;
}

const capacity = (fake: FakeCharger) => getField(parseBak(fake.bak), 1, FIELD_BY_KEY.get('capacity_mAh')!);
const record = (fake: FakeCharger) => fake.bak.slice(RECORDS_OFFSET + RECORD_SIZE, RECORDS_OFFSET + 2 * RECORD_SIZE);
const storeOrders = (fake: FakeCharger) => fake.writes.filter(([address]) => address === 0x8004);

async function changeAndReview(v: Awaited<ReturnType<typeof read>>): Promise<void> {
  await v.page.fill('#f-capacity_mAh', '2200');
  await v.page.press('#f-capacity_mAh', 'Tab');
  await v.page.click('#review');
}

/** Reads the memories with ?amps, then lets channels run as if they were started on the charger. */
async function running(memory: [string, number][], channels: [at: number, run: number, current: number, mV: number][]) {
  const fake = new FakeCharger();
  const bak = parseBak(fake.bak);
  for (const [key, value] of [['cells', 1], ['channel_mode', 0], ...memory] as [string, number][]) setField(bak, 1, key, value);
  fake.bak = bak.bytes;
  const v = await visit();
  await plugIn(v.page, fake);
  await v.page.goto(`${SITE}/manage.html?amps`);
  await v.page.click('#connect');
  await v.page.click('#read-memories');
  await v.page.click('#live-tab');
  for (const [at, run, current, mV] of channels) { fake.input.set(at + 4, current & 0xffff); fake.input.set(at + 6, mV); fake.input.set(at + 55, run); }
  return { ...v, fake };
}

describe('USB in the browser', () => {
  test('connecting only reads live values, and writes nothing to the charger', async () => {
    const fake = new FakeCharger();
    const v = await connect(fake);
    await v.page.locator('#link-state', { hasText: 'Connected' }).waitFor();
    assert.match(await v.page.textContent('#app') ?? '', /DX8, firmware 1\.19/);
    assert.deepEqual(fake.writes, []);
    assert.equal(new URL(v.page.url()).hash, '#dx8/live');
    await end(v);
  });

  test('the page stays on Live after the memories are read', async () => {
    const v = await connect();
    await v.page.click('#read-memories');
    await v.page.locator('#live-tab[aria-current]').waitFor();
    assert.equal(await v.page.locator('.memories').count(), 0);
    assert.equal(new URL(v.page.url()).hash, '#dx8/live');
    await end(v);
  });

  test('the memories are read on a click, and only the selection is written', async () => {
    const v = await read();
    assert.equal(await v.page.textContent('#device'), 'DX8');
    assert.equal(await v.page.locator('.memories li').count(), 3);
    assert.ok(v.fake.writes.every(([address]) => address === 0x8001));
    assert.equal(await v.page.locator('#live-tab').count(), 1);
    await end(v);
  });

  test('the memories can be read again next to the Live tab, and unwritten changes are asked about first', async () => {
    const v = await read();
    await v.page.fill('#f-capacity_mAh', '2200');
    await v.page.press('#f-capacity_mAh', 'Tab');
    v.page.once('dialog', (d) => void d.dismiss());
    await v.page.click('#read-memories');
    assert.equal(await v.page.inputValue('#f-capacity_mAh'), '2200');
    v.page.once('dialog', (d) => void d.accept());
    await v.page.click('#read-memories');
    await v.page.locator('#memories-tab:not([disabled])').waitFor();
    assert.equal(await v.page.getAttribute('#live-tab', 'aria-current'), 'page'); // the read ends on Live
    await v.page.click('#memories-tab');
    assert.notEqual(await v.page.inputValue('#f-capacity_mAh'), '2200');
    assert.ok(v.fake.writes.every(([address]) => address === 0x8001));
    await end(v);
  });

  test('reading again keeps Stop within reach of a running channel, and what can be undone', async () => {
    const v = await read();
    await changeAndReview(v);
    await v.page.check('#ack');
    await downloaded(v.page, () => v.page.click('#write'));
    await v.page.getByRole('button', { name: 'Done' }).click();
    v.fake.input.set(0x104, 100).set(0x106, 3900).set(0x137, 7);
    await v.page.evaluate(() => {
      new MutationObserver((_, seen) => {
        if (!document.getElementById('read-status')?.textContent?.startsWith('Reading memory')) return;
        document.getElementById('live-tab')!.click(); // draws the page again in the middle of the read
        history.replaceState(null, '', '#dx8/memories');
        window.dispatchEvent(new HashChangeEvent('hashchange'));
        (window as unknown as { stayedLive: boolean }).stayedLive = !document.querySelector('.memories') && location.hash === '#dx8/live';
        (window as unknown as { stopReady: boolean }).stopReady = !(document.getElementById('stop-1') as HTMLButtonElement).disabled;
        seen.disconnect();
      }).observe(document.getElementById('app')!, { subtree: true, childList: true, characterData: true });
    });
    await v.page.click('#read-memories');
    await v.page.waitForFunction(() => (window as unknown as { stopReady?: boolean }).stopReady !== undefined);
    assert.equal(await v.page.evaluate(() => (window as unknown as { stopReady: boolean }).stopReady), true);
    assert.equal(await v.page.evaluate(() => (window as unknown as { stayedLive: boolean }).stayedLive), true);
    await v.page.locator('#memories-tab:not([disabled])').waitFor();
    await v.page.click('#menu-button');
    assert.equal(await v.page.locator('#undo-write').isVisible(), true);
    await end(v);
  });

  test('an edit is written after it was confirmed, and can be undone', async () => {
    const v = await read();
    const before = record(v.fake);
    await changeAndReview(v);
    assert.equal(await v.page.locator('#write').isDisabled(), true);
    assert.equal(storeOrders(v.fake).length, 0);
    await v.page.check('#ack');
    const backup = await downloaded(v.page, () => v.page.click('#write'));
    await v.page.locator('#dialog-title', { hasText: 'Written to the charger' }).waitFor();
    assert.equal(capacity(v.fake), 2200);
    // The backup offered before the first write holds what the charger had.
    const old = snapshotToBak(importSnapshot(new TextDecoder().decode(backup.bytes)));
    assert.equal(getField(old, 1, FIELD_BY_KEY.get('capacity_mAh')!), 5600);

    await v.page.getByRole('button', { name: 'Done' }).click();
    await v.page.click('#menu-button');
    await v.page.click('#undo-write');
    await v.page.click('#undo-now');
    await v.page.locator('#dialog-title', { hasText: 'The old version is back' }).waitFor();
    assert.deepEqual(record(v.fake), before);
    await end(v);
  });

  test('a write the charger does not store is reported', async () => {
    const fake = new FakeCharger();
    fake.onOrder = 'ignore';
    const v = await read(fake);
    await changeAndReview(v);
    await v.page.uncheck('#backup-first');
    await v.page.check('#ack');
    await v.page.click('#write');
    await v.page.locator('#dialog-title', { hasText: 'The write was stopped' }).waitFor();
    assert.match(await v.page.textContent('#dialog [role="alert"]') ?? '', /LiPo_test/);
    assert.equal(capacity(fake), 5600);
    await end(v);
  });

  test('the live values follow the charger, and Stop stops the channel', async () => {
    const fake = new FakeCharger();
    fake.input.set(0x137, 7); // CH-1 is charging
    fake.input.set(0x104, 45);
    const v = await connect(fake);
    await v.page.locator('#state-1', { hasText: /charg/i }).waitFor();
    await v.page.click('#stop-1');
    await v.page.locator('#state-1', { hasNotText: /charg|stopping/i }).waitFor();
    assert.ok(storeOrders(fake).some(([, order]) => order === 0));
    assert.equal(fake.input.get(0x137), 1);
    await end(v);
  });

  test('alerts tell of an end, an error and a lost connection, but not of an asked disconnect', async () => {
    const fake = new FakeCharger();
    fake.input.set(0x137, 7); // CH-1 is charging
    const v = await visit();
    const usb = await plugIn(v.page, fake);
    await v.page.addInitScript(() => {
      const seen: string[] = [];
      class Told { static permission = 'granted'; static requestPermission = async () => 'granted'; constructor(title: string) { seen.push(title); } }
      Object.assign(window, { Notification: Told, seen });
    });
    const told = () => v.page.evaluate(() => (window as unknown as { seen: string[] }).seen);
    const tell = (n: number) => v.page.waitForFunction((count) => (window as unknown as { seen: string[] }).seen.length === count, n);
    await v.page.goto(`${SITE}/manage.html`);
    await v.page.click('#connect');
    await v.page.locator('#state-1', { hasText: /charg/i }).waitFor();
    await v.page.check('#alerts-on');
    await tell(1); // the one that shows what an alert is like
    fake.input.set(0x137, 40);
    await tell(2);
    fake.input.set(0x237, 41);
    await tell(3);
    await v.page.waitForTimeout(2500); // read again twice: nothing is told a second time
    assert.deepEqual(await told(), ['Alerts are on', 'CH-1 finished', 'CH-2 stopped with an error']);
    await v.page.click('#disconnect');
    await v.page.click('#connect'); // the end and the error are old now
    await v.page.locator('#state-1', { hasText: 'Finished' }).waitFor();
    assert.equal((await told()).length, 3);
    assert.equal(await v.page.locator('#alerts-on').isChecked(), true);
    await usb.unplug();
    await tell(4);
    assert.equal((await told())[3], 'Charger connection lost');
    await end(v);
  });

  test('a run started from the page shows its memory, set current and target voltage; one from the charger does not', async () => {
    const fake = new FakeCharger();
    const bak = parseBak(fake.bak);
    for (const [key, value] of [['cells', 1], ['channel_mode', 0], ['charge_current_A', 0.5], ['full_charge_mV', 4200]] as [string, number][]) setField(bak, 1, key, value);
    fake.bak = bak.bytes;
    fake.input.set(0x106, 3900);
    const v = await connect(fake);
    await v.page.click('#read-memories');
    await v.page.click('#live-tab');
    await v.page.click('#start-1');
    await v.page.selectOption('#start-memory-1', '1');
    await v.page.click('#start-next-1');
    await v.page.check('#start-fits-1');
    await v.page.click('#start-now-1');
    await v.page.locator('#job-1', { hasText: 'LiPo_test Charge 1S, 4.20 V per cell' }).waitFor();
    await v.page.locator('#values-1', { hasText: 'Set 0.50 A' }).waitFor();
    await v.page.locator('#values-1', { hasText: 'Target 4.20 V' }).waitFor();
    // An error, cleared on the charger, and the next reading already shows a new run.
    await v.page.waitForTimeout(21_000); // the page watches a start for 20 seconds, and would stop an error in it
    fake.input.set(0x104, 0);
    fake.input.set(0x137, 41);
    await v.page.locator('#state-1', { hasText: /error/i }).waitFor();
    fake.input.set(0x104, 45);
    fake.input.set(0x137, 7);
    await v.page.locator('#job-1', { hasText: 'Memory and program unknown' }).waitFor();
    // Back to a page start for the rest.
    await v.page.click('#stop-1');
    await v.page.locator('#state-1', { hasText: 'Stopped' }).waitFor();
    await v.page.click('#clear-1');
    await v.page.locator('#state-1', { hasText: 'Ready' }).waitFor();
    await v.page.click('#start-1');
    await v.page.selectOption('#start-memory-1', '1');
    await v.page.click('#start-next-1');
    await v.page.check('#start-fits-1');
    await v.page.click('#start-now-1');
    await v.page.locator('#values-1', { hasText: 'Set 0.50 A' }).waitFor();
    if (process.env.SHOT_PAGE) await v.page.locator('.channels').screenshot({ path: process.env.SHOT_PAGE });
    if (process.env.SHOT_PHONE) { await v.page.setViewportSize({ width: 390, height: 844 }); await v.page.emulateMedia({ colorScheme: 'dark' }); await v.page.locator('.channel').first().screenshot({ path: process.env.SHOT_PHONE }); }

    // Stopped, and started again on the charger: nothing is known of that run.
    await v.page.click('#stop-1');
    await v.page.locator('#state-1', { hasText: 'Stopped' }).waitFor();
    fake.input.set(0x104, 45);
    fake.input.set(0x137, 7);
    await v.page.locator('#job-1', { hasText: 'Memory and program unknown' }).waitFor();
    assert.doesNotMatch(await v.page.textContent('#values-1') ?? '', /Set |Target /);
    if (process.env.SHOT_CHARGER) await v.page.locator('.channels').screenshot({ path: process.env.SHOT_CHARGER });
    await end(v);
  });

  test('a storage keeps its discharge setting at no current, and a run is forgotten also with the Live tab closed', async () => {
    const fake = new FakeCharger();
    const bak = parseBak(fake.bak);
    for (const [key, value] of [['cells', 1], ['channel_mode', 0], ['charge_current_A', 0.5], ['discharge_current_A', 1], ['storage_mV', 3850]] as [string, number][]) setField(bak, 1, key, value);
    fake.bak = bak.bytes;
    fake.input.set(0x106, 4000);
    fake.startCurrent = -45;
    const v = await connect(fake);
    await v.page.click('#read-memories');
    await v.page.click('#live-tab');
    await v.page.click('#start-1');
    await v.page.selectOption('#start-memory-1', '1');
    await v.page.selectOption('#start-program-1', 'storage');
    await v.page.click('#start-next-1');
    await v.page.check('#start-fits-1');
    await v.page.click('#start-now-1');
    await v.page.locator('#values-1', { hasText: 'Set 1.00 A' }).waitFor();
    fake.input.set(0x104, 0);
    fake.input.set(0x106, 3850);
    await v.page.locator('#values-1', { hasText: '3.85 V' }).waitFor();
    await v.page.locator('#values-1', { hasText: 'Set 1.00 A' }).waitFor();

    // Away from the Live tab the channel gets ready, and a run is started on the charger.
    await v.page.click('#memories-tab');
    fake.input.set(0x137, 0);
    await v.page.waitForTimeout(2500);
    fake.input.set(0x104, 45);
    fake.input.set(0x137, 7);
    await v.page.click('#live-tab');
    await v.page.locator('#job-1', { hasText: 'Memory and program unknown' }).waitFor();
    await end(v);
  });

  test('a storage that ends while the Live tab is closed shows its discharge setting', async () => {
    const fake = new FakeCharger();
    const bak = parseBak(fake.bak);
    for (const [key, value] of [['cells', 1], ['channel_mode', 0], ['charge_current_A', 0.5], ['discharge_current_A', 1], ['storage_mV', 3850]] as [string, number][]) setField(bak, 1, key, value);
    fake.bak = bak.bytes;
    fake.input.set(0x106, 4000);
    fake.startCurrent = 0; // no current yet while the Live tab is open
    const v = await connect(fake);
    await v.page.click('#read-memories');
    await v.page.click('#live-tab');
    await v.page.click('#start-1');
    await v.page.selectOption('#start-memory-1', '1');
    await v.page.selectOption('#start-program-1', 'storage');
    await v.page.click('#start-next-1');
    await v.page.check('#start-fits-1');
    await v.page.click('#start-now-1');
    await v.page.locator('#state-1', { hasText: /charg/i }).waitFor();
    await v.page.click('#memories-tab');
    fake.input.set(0x104, -45 & 0xffff);
    fake.input.set(0x137, 13);
    await v.page.waitForTimeout(2500);
    fake.input.set(0x104, 0);
    fake.input.set(0x106, 3850);
    fake.input.set(0x137, 40);
    await v.page.waitForTimeout(2500);
    await v.page.click('#live-tab');
    await v.page.locator('#values-1', { hasText: 'Set 1.00 A' }).waitFor();
    await end(v);
  });

  test('a start that had to be undone is told by an alert', async () => {
    const fake = new FakeCharger();
    const bak = parseBak(fake.bak);
    setField(bak, 1, 'cells', 1);
    setField(bak, 1, 'channel_mode', 0);
    fake.bak = bak.bytes;
    fake.input.set(0x106, 3800); // one cell on CH-1
    fake.onStart = 'ignore';
    const v = await visit();
    await plugIn(v.page, fake);
    await v.page.addInitScript(() => {
      const seen: string[] = [];
      class Told { static permission = 'granted'; static requestPermission = async () => 'granted'; constructor(title: string) { seen.push(title); } }
      Object.assign(window, { Notification: Told, seen });
    });
    await v.page.goto(`${SITE}/manage.html`);
    await v.page.click('#connect');
    await v.page.click('#read-memories');
    await v.page.click('#live-tab');
    await v.page.check('#alerts-on');
    await v.page.click('#start-1');
    await v.page.selectOption('#start-memory-1', '1');
    await v.page.click('#start-next-1');
    await v.page.check('#start-fits-1');
    await v.page.click('#start-now-1');
    await v.page.waitForFunction(() => (window as unknown as { seen: string[] }).seen.includes('CH-1 did not start properly'), undefined, { timeout: 30_000 });
    await end(v);
  });

  test('unplugging keeps what was read, and nothing more can be written', async () => {
    const v = await read();
    await v.unplug();
    await v.page.locator('#notice', { hasText: 'disconnected' }).waitFor();
    assert.equal(await v.page.locator('.memories li').count(), 3);
    assert.equal(await v.page.locator('#f-capacity_mAh').isDisabled(), true);
    assert.equal(await v.page.locator('#live-tab').count(), 0);
    await end(v);
  });

  test('a USB backup is saved and opens again, view only', async () => {
    const v = await read();
    await v.page.click('#menu-button');
    const backup = await downloaded(v.page, () => v.page.click('#save-usb'));
    assert.match(backup.name, /^DX8-usb-backup-.*\.json$/);
    await v.page.click('#menu-button');
    await v.page.click('#close');
    await v.page.setInputFiles('#file', upload(backup.name, backup.bytes));
    await v.page.locator('#notice', { hasText: 'View only: this is a USB backup' }).waitFor();
    assert.equal(await v.page.locator('.memories li').count(), 3);
    await end(v);
  });

  test('a firmware that writing was not tried on is view only', async () => {
    const fake = new FakeCharger();
    fake.input.set(7, 1108);
    const v = await read(fake);
    assert.match(await v.page.textContent('#notice') ?? '', /View only/);
    assert.equal(await v.page.locator('#f-capacity_mAh').isDisabled(), true);
    assert.equal(await v.page.locator('#review').isHidden(), true);
    await end(v);
  });

  test('a newer firmware can be written, and says so', async () => {
    const fake = new FakeCharger();
    fake.input.set(7, 1200);
    const v = await read(fake);
    assert.match(await v.page.textContent('#notice') ?? '', /1\.20 is newer than the editor was tried with.*Starting a channel from this page is off/);
    assert.equal(await v.page.locator('#f-capacity_mAh').isDisabled(), false);
    await end(v);
  });

  test('a browser without WebHID says so', async () => {
    const v = await visit();
    await v.page.addInitScript(() => { delete (Navigator.prototype as unknown as { hid?: unknown }).hid; });
    await v.page.goto(`${SITE}/manage.html`);
    assert.equal(await v.page.locator('#connect').isDisabled(), true);
    assert.match(await v.page.textContent('#usb-status') ?? '', /Needs Chrome or Edge/);
    await v.page.goto(`${SITE}/capture.html`);
    assert.equal(await v.page.locator('#connect').isDisabled(), true);
    await end(v);
  });

  test('the capture page saves what the charger answers, without its serial number', async () => {
    const v = await visit();
    const { fake } = await plugIn(v.page);
    fake.bak.set(Buffer.from('1234567890'), 0x10);
    await v.page.goto(`${SITE}/capture.html`);
    await v.page.click('#connect');
    await v.page.locator('#status', { hasText: 'Done. Save the file' }).waitFor();
    assert.equal(await v.page.locator('#names li').count(), 3);
    const file = await downloaded(v.page, () => v.page.click('#save'));
    assert.match(file.name, /^icharger-capture-\d+-.*\.json$/);
    const text = new TextDecoder().decode(file.bytes);
    assert.equal(JSON.parse(text).memories.length, 3);
    assert.doesNotMatch(text, /1234567890|31323334353637383930/);
    assert.ok(fake.writes.every(([address]) => address === 0x8001), 'only the selection is written');
    await end(v);
  });
});

/** A bridge at 192.168.1.50 with the FakeCharger behind it, speaking as esp32/main/api.c does. */
async function bridge(fake = new FakeCharger()) {
  const v = await visit();
  const signIns: string[] = [];
  let drop = () => {};
  await v.page.routeWebSocket('ws://192.168.1.50/api/hid', (ws) => {
    drop = () => void ws.close();
    ws.onMessage((message) => {
      if (typeof message === 'string') {
        signIns.push(message);
        if (message !== 'admin:secret-password') { ws.send('Wrong user or password'); void ws.close(); } else ws.send('ok');
        return;
      }
      void (async () => {
        await fake.send(Uint8Array.from(message.subarray(2)));
        const reply = await fake.receive();
        fake.drain();
        ws.send(Buffer.concat([message.subarray(0, 2), reply ?? new Uint8Array()]));
      })();
    });
  });
  await v.page.goto(`${SITE}/manage.html`);
  await v.page.check('#by-network');
  const signIn = async (password: string) => {
    await v.page.fill('#bridge-address', '192.168.1.50');
    await v.page.fill('#bridge-password', password);
    await v.page.click('#bridge-connect');
  };
  return { ...v, fake, signIns, signIn, drop: () => drop() };
}

describe('over the network', () => {
  test('only the picked way is asked about, and the pick is remembered', async () => {
    const v = await visit();
    await plugIn(v.page);
    await v.page.goto(`${SITE}/manage.html`);
    const shown = async () => Promise.all(['#connect', '#bridge-address', '#ble-connect'].map((id) => v.page.locator(id).isVisible()));
    assert.deepEqual(await shown(), [true, false, false]);
    await v.page.check('#by-network');
    assert.deepEqual(await shown(), [false, true, false]);
    await v.page.reload();
    assert.deepEqual(await shown(), [false, true, false]);
    await end(v);
  });

  test('a wrong password is told, and nothing reaches the charger', async () => {
    const v = await bridge();
    await v.signIn('not-the-password');
    await v.page.locator('#notice', { hasText: 'Wrong user or password' }).waitFor();
    assert.equal(v.fake.requests, 0);
    await end(v);
  });

  test('the live values and memories are read and an edit is written, as over USB', async () => {
    const v = await bridge();
    await v.signIn('secret-password');
    await v.page.locator('#link-state', { hasText: 'Connected' }).waitFor();
    assert.deepEqual(v.fake.writes, []);
    await v.page.click('#read-memories');
    await v.page.click('#memories-tab');
    await v.page.locator('.memories button.pick', { has: v.page.getByText('LiPo_test', { exact: true }) }).click();
    await v.page.fill('#f-capacity_mAh', '2200');
    await v.page.press('#f-capacity_mAh', 'Tab');
    await v.page.click('#review');
    await v.page.locator('#dialog .ack input').last().check();
    await v.page.locator('#dialog button.primary').click();
    await v.page.locator('#dialog button', { hasText: 'Done' }).click();
    assert.equal(capacity(v.fake), 2200);
    v.drop();
    await v.page.locator('#notice', { hasText: 'disconnected' }).waitFor();
    await end(v);
  });

  test('an address outside the own network is refused before anything is sent', async () => {
    const v = await bridge();
    // The second one looks private, but the browser reads its leading zero as octal: 8.0.0.1.
    for (const address of ['8.8.8.8', '010.0.0.1']) {
      await v.page.fill('#bridge-address', address);
      await v.page.fill('#bridge-password', 'secret-password');
      await v.page.click('#bridge-connect');
      await v.page.locator('#notice', { hasText: 'own network' }).waitFor();
    }
    assert.deepEqual(v.signIns, []);
    await end(v);
  });

  test('a charge started on the charger gets a new current, once the person names the memory', async () => {
    const v = await running([['charge_current_A', 0.5]], [[0x200, 7, 50, 3900]]);
    v.fake.limits = [50, 4200];
    await v.page.selectOption('#pick-memory-2', '1');
    assert.equal(await v.page.inputValue('#pick-kind-2'), 'charge');
    await v.page.click('#pick-go-2');
    await v.page.fill('#amps-value-2', '0.3');
    await v.page.click('#amps-go-2');
    await v.page.locator('#amps-note-2', { hasText: 'followed: 0.30 A' }).waitFor({ timeout: 30_000 });
    assert.deepEqual(v.fake.limits, [30, 4200]);
    await end(v);
  });

  test('a regen output gets a new current and voltage limit', async () => {
    const v = await running([['regen_mode', 2], ['regen_voltage_limit_V', 13.5], ['regen_current_limit_A', 0.5]],
      [[0x100, 13, -100, 3900], [0x200, 38, 45, 12000]]);
    v.fake.limits = [50, 13500];
    await v.page.locator('#pick-2').waitFor();
    assert.equal(await v.page.inputValue('#pick-kind-2'), 'output');
    await v.page.selectOption('#pick-memory-2', '1');
    await v.page.click('#pick-go-2');
    await v.page.fill('#amps-value-2', '0.2');
    await v.page.fill('#amps-volts-2', '12.6');
    await v.page.click('#amps-go-2');
    await v.page.locator('#amps-note-2', { hasText: 'followed: 0.20 A' }).waitFor({ timeout: 30_000 });
    assert.deepEqual(v.fake.limits, [20, 12600]);
    await v.page.locator('section.channel').nth(1).screenshot({ path: process.env['SHOT'] ?? '/dev/null', type: 'png' });
    await end(v);
  });
});

/** A bridge with the FakeCharger behind it, picked over Web Bluetooth and speaking as esp32/main/ble.c does. */
async function bleBridge(fake = new FakeCharger(), unpaired = 0) {
  const v = await visit();
  const signIns: string[] = [];
  await v.page.exposeFunction('bleWrite', async (id: string, data: number[]) => {
    if (id === 'sign-in') {
      const text = new TextDecoder().decode(Uint8Array.from(data));
      signIns.push(text);
      return [...new TextEncoder().encode(text === 'admin:secret-password' ? 'ok' : 'Wrong user or password')];
    }
    if (data.length < 2) {
      if (unpaired-- > 0) throw new Error('GATT Error: Not paired');
      signIns.push('(pairing)');
      return []; // ignored by the bridge
    }
    await fake.send(Uint8Array.from(data.slice(2)));
    const reply = await fake.receive();
    fake.drain();
    return [...data.slice(0, 2), ...(reply ?? [])];
  });
  await v.page.addInitScript(() => {
    const write = (window as unknown as { bleWrite(id: string, data: number[]): Promise<number[]> }).bleWrite;
    const device = Object.assign(new EventTarget(), { gatt: {} as Record<string, unknown> });
    const characteristic = (id: string) => {
      const c = Object.assign(new EventTarget(), {
        value: undefined as DataView | undefined,
        async startNotifications() {},
        async writeValueWithResponse(data: Uint8Array) {
          if (!device.gatt.connected) throw new Error('not connected');
          const answer = await write(id, [...data]);
          c.value = new DataView(Uint8Array.from(answer).buffer);
          c.dispatchEvent(new Event('characteristicvaluechanged'));
        },
      });
      return c;
    };
    const byUuid = new Map<string, unknown>();
    Object.assign(device.gatt, {
      connected: false,
      async connect() {
        device.gatt.connected = true;
        return { getPrimaryService: async () => ({ getCharacteristic: async (uuid: string) => {
          if (!byUuid.has(uuid)) byUuid.set(uuid, characteristic(uuid.startsWith('6b1c0002') ? 'sign-in' : 'report'));
          return byUuid.get(uuid);
        } }) };
      },
      disconnect() {
        device.gatt.connected = false;
        device.dispatchEvent(new Event('gattserverdisconnected'));
      },
    });
    Object.defineProperty(navigator, 'bluetooth', { configurable: true, value: { requestDevice: async () => device } });
    Object.assign(window, { dropBridge: () => (device.gatt.disconnect as () => void)() });
  });
  await v.page.goto(`${SITE}/manage.html`);
  await v.page.check('#by-bluetooth');
  const signIn = async (password: string) => {
    await v.page.fill('#ble-password', password);
    await v.page.click('#ble-connect');
  };
  const drop = () => v.page.evaluate(() => (window as unknown as { dropBridge(): void }).dropBridge());
  return { ...v, fake, signIns, signIn, drop };
}

describe('over Bluetooth', () => {
  test('the password waits until the link has taken a write, as while the PIN is asked for', async () => {
    const v = await bleBridge(new FakeCharger(), 1);
    await v.signIn('secret-password');
    await v.page.locator('#link-state', { hasText: 'Connected' }).waitFor();
    assert.deepEqual(v.signIns, ['(pairing)', 'admin:secret-password']);
    await end(v);
  });

  test('a browser without it shows what is needed, and asks for no password', async () => {
    const v = await visit();
    await v.page.addInitScript(() => { Object.defineProperty(navigator, 'bluetooth', { configurable: true, value: undefined }); });
    await v.page.goto(`${SITE}/manage.html`);
    await v.page.check('#by-bluetooth');
    assert.equal(await v.page.locator('#ble-connect').isDisabled(), true);
    assert.equal(await v.page.locator('#ble-password').count(), 0);
    const card = await v.page.textContent('#way-bluetooth') ?? '';
    assert.match(card, /firmware 0\.6\.1 or newer/);
    assert.match(card, /Needs Chrome or Edge on Android/);
    await end(v);
  });

  test('a failed try leaves its reason by the button, and the log with its steps', async () => {
    const v = await bleBridge();
    await v.signIn('not-the-password');
    await v.page.locator('#ble-status', { hasText: 'Wrong user or password' }).waitFor();
    await v.page.locator('#usb-log summary').click();
    await v.page.locator('#usb-log pre', { hasText: 'Bluetooth: paired, signing in' }).waitFor();
    await v.page.evaluate(() => {
      (navigator as unknown as { bluetooth: { requestDevice(): Promise<never> } }).bluetooth.requestDevice =
        async () => { throw new DOMException('User cancelled the requestDevice() chooser.', 'NotFoundError'); };
    });
    await v.signIn('secret-password');
    await v.page.locator('#ble-status', { hasText: 'no bridge was picked' }).waitFor();
    await end(v);
  });

  test('a wrong password is told, and nothing reaches the charger', async () => {
    const v = await bleBridge();
    await v.signIn('not-the-password');
    await v.page.locator('#notice', { hasText: 'Wrong user or password' }).waitFor();
    assert.equal(v.fake.requests, 0);
    await end(v);
  });

  test('the live values and memories are read and an edit is written, and a dropped link is told', async () => {
    const v = await bleBridge();
    await v.signIn('secret-password');
    await v.page.locator('#link-state', { hasText: 'Connected' }).waitFor();
    // The password goes out only after a write that the bridge takes on a paired link alone.
    assert.deepEqual(v.signIns, ['(pairing)', 'admin:secret-password']);
    assert.deepEqual(v.fake.writes, []);
    await v.page.click('#read-memories');
    await v.page.click('#memories-tab');
    await v.page.locator('.memories button.pick', { has: v.page.getByText('LiPo_test', { exact: true }) }).click();
    await v.page.fill('#f-capacity_mAh', '2200');
    await v.page.press('#f-capacity_mAh', 'Tab');
    await v.page.click('#review');
    await v.page.locator('#dialog .ack input').last().check();
    await v.page.locator('#dialog button.primary').click();
    await v.page.locator('#dialog button', { hasText: 'Done' }).click();
    assert.equal(capacity(v.fake), 2200);
    await v.drop();
    await v.page.locator('#notice', { hasText: 'disconnected' }).waitFor();
    await end(v);
  });
});

test('an S6 shows one channel', async () => {
  const fake = new FakeCharger();
  fake.input.set(0, 162).set(7, 2103).set(9, 156);
  for (let r = 0x111; r < 0x11b; r++) fake.input.set(r, 3904);
  const v = await connect(fake);
  await v.page.locator('#link-state', { hasText: 'Connected' }).waitFor();
  assert.equal(await v.page.getByText('under testing').count(), 0);
  assert.equal(await v.page.locator('#live .channel').count(), 1);
  await v.page.getByText('If a channel is running, it is stopped when reading disturbs it.').waitFor();
  assert.equal(await v.page.locator('#no-cells-1').isVisible(), true);
  assert.equal(fake.writes.length, 0);
  if (process.env.SHOT) await v.page.screenshot({ path: process.env.SHOT, fullPage: true });
  await end(v);
});

test('an S6 setup edit is written with its 156 bytes after it was confirmed, and can be undone', async () => {
  const v = await connect(s6());
  await v.page.click('#read-memories');
  await v.page.click('#setup');
  const whole = () => v.fake.bak.slice(0x200, 0x2b4);
  const before = whole();
  await v.page.fill('#s-key_tone_volume', '7');
  await v.page.press('#s-key_tone_volume', 'Tab');
  await v.page.click('#review');
  await v.page.check('#ack');
  await downloaded(v.page, () => v.page.click('#write'));
  await v.page.locator('#dialog-title', { hasText: 'Written to the charger' }).waitFor();
  const after = whole();
  assert.notDeepEqual(after, before);
  assert.deepEqual(after.slice(156), before.slice(156));

  await v.page.getByRole('button', { name: 'Done' }).click();
  await v.page.click('#menu-button');
  await v.page.click('#undo-write');
  await v.page.click('#undo-now');
  await v.page.locator('#dialog-title', { hasText: 'The old version is back' }).waitFor();
  assert.deepEqual(whole(), before);
  await end(v);
});

test('an S6 says before a start that starting was not tried on it', async () => {
  const fake = s6();
  fake.input.set(0x106, 3900);
  const v = await connect(fake);
  await v.page.click('#read-memories');
  await v.page.click('#live-tab');
  await v.page.getByText('Start and answering questions have not been tried on a real S6').waitFor();
  fake.ask(1);
  await v.page.getByText('On a DX8 this number means').waitFor();
  const yes = v.page.getByRole('button', { name: 'Yes', exact: true });
  assert.equal(await yes.isDisabled(), true);
  await v.page.check('#question-read-1');
  assert.equal(await yes.isDisabled(), false);
  fake.input.set(0x137, 0).set(0x139, 0);
  await v.page.locator('#start-1:not([disabled])').waitFor();
  await v.page.click('#start-1');
  await v.page.selectOption('#start-memory-1', '2');
  await v.page.click('#start-next-1');
  await v.page.getByText('Starting from here has not been tried on a real S6').waitFor();
  assert.equal(await v.page.locator('#start-2').count(), 0);
  assert.equal(fake.started.length, 0);
  if (process.env.SHOT) await v.page.screenshot({ path: process.env.SHOT, fullPage: true });
  await end(v);
});

test('an S6 that still holds the results of a run says why its memories cannot be read', async () => {
  const fake = s6();
  fake.input.set(0x137, 1).set(7, 2000); // stopped, with its results, on a firmware that needs a ready channel
  const v = await connect(fake);
  await v.page.locator('#read-why', { hasText: 'Not running' }).waitFor();
  assert.equal(await v.page.locator('#read-memories').isDisabled(), true);
  await v.page.locator('#read-why', { hasText: 'Clear it on the charger' }).waitFor();
  fake.input.set(0x137, 0);
  await v.page.locator('#read-memories:not([disabled])').waitFor();
  assert.equal(await v.page.locator('#read-why').textContent(), '');
  await end(v);
});

test('an S6 memories can be read while its channel runs, with no word that this is untried', async () => {
  const fake = s6();
  fake.input.set(0x137, 7).set(0x104, 100).set(0x106, 3900);
  const v = await connect(fake);
  await v.page.getByText('If a channel is running, it is stopped when reading disturbs it.').waitFor();
  assert.equal(await v.page.getByText('Reading during a run has not been tried').count(), 0);
  await v.page.click('#read-memories');
  await v.page.locator('#memories-tab').waitFor();
  assert.equal(fake.writes.filter(([a]) => a === 0x8004).length, 0);
  await end(v);
});

test('an S6 offers to test how it numbers memories, only with nothing connected', async () => {
  const fake = s6();
  fake.onStart = 'no battery';
  const v = await connect(fake);
  await v.page.click('#read-memories');
  await v.page.click('#live-tab');
  await v.page.click('#start-1');
  await v.page.selectOption('#start-memory-1', '1');
  await v.page.click('#start-next-1');
  await v.page.click('#test-numbering');
  await v.page.getByText('This charger goes by slot.').waitFor();
  assert.equal(fake.started.length, 1);
  assert.equal(await v.page.locator('#graph-on-1').isChecked(), false);
  await end(v);
});
