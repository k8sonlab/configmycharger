import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { getDisplayName, getField, listRecords, parseBak, setField, RECORDS_OFFSET, RECORD_SIZE } from '../src/core/bak.ts';
import { FIELD_BY_KEY } from '../src/core/fields.ts';
import { getSystem, DX8_SYSTEM } from '../src/core/system.ts';
import { syntheticBak, syntheticDuoBak, syntheticDx12Bak, syntheticSetupBak } from '../tests/helpers.ts';
import { SITE, downloaded, end, startBrowser, stopBrowser, upload, visit, type Visit } from './harness.ts';

before(startBrowser);
after(stopBrowser);

async function editor(file?: { name: string; bytes: Uint8Array }): Promise<Visit> {
  const v = await visit();
  await v.page.goto(`${SITE}/manage.html`);
  if (file) {
    await v.page.setInputFiles('#file', upload(file.name, file.bytes));
    await v.page.locator('.memories').waitFor();
  }
  return v;
}

const synthetic = () => ({ name: 'mine.bak', bytes: syntheticSetupBak() });
const pick = (v: Visit, name: string) => v.page.locator('.memories button.pick', { has: v.page.getByText(name, { exact: true }) }).click();
const names = (v: Visit) => v.page.locator('.memories .name').allTextContents();

/** Types into a setting and leaves it, as a person does. */
async function type(v: Visit, id: string, text: string): Promise<void> {
  await v.page.fill(`#${id}`, text);
  await v.page.press(`#${id}`, 'Tab');
}

/** Goes through "Review and save" and returns the file that is downloaded. */
async function save(v: Visit): Promise<{ name: string; bytes: Uint8Array }> {
  await v.page.click('#review');
  const button = v.page.getByRole('button', { name: 'Download new .bak' });
  assert.equal(await button.isDisabled(), true, 'nothing is saved before the box is ticked');
  await v.page.check('#ack');
  return downloaded(v.page, () => button.click());
}

const changedOffsets = (a: Uint8Array, b: Uint8Array) => [...a.keys()].filter((i) => a[i] !== b[i]);
const setting = (bytes: Uint8Array, slot: number, key: string) => getField(parseBak(bytes), slot, FIELD_BY_KEY.get(key)!);

describe('backup editor', () => {
  test('a DX12 current above 30 A lives only in synchronous mode, also through Undo', async () => {
    const source = parseBak(syntheticDx12Bak());
    const slot = source.order[0]!; // the memory the editor opens with
    setField(source, slot, 'channel_mode', 1);
    setField(source, slot, 'charge_current_A', 50);
    setField(source, slot, 'discharge_current_A', 40);
    const v = await editor({ name: 'sync.bak', bytes: source.bytes });
    const tab = (name: string) => v.page.getByRole('tab', { name, exact: true }).click();
    const current = async (name: 'charge' | 'discharge') => {
      await tab(name === 'charge' ? 'Charge' : 'Discharge');
      return { value: Number(await v.page.inputValue(`#f-${name}_current_A`)), undo: await v.page.locator(`#f-${name}_current_A-undo`).count() };
    };
    const mode = async (value: string) => { await tab('Options'); await v.page.selectOption('#f-channel_mode', value); };

    await mode('0');
    assert.deepEqual(await current('charge'), { value: 30, undo: 0 });
    assert.deepEqual(await current('discharge'), { value: 30, undo: 0 });
    await v.page.click('#review');
    const changes = await v.page.locator('body').innerText();
    assert.match(changes, /Charge current\s+50\.00 A\s+30\.00 A/);
    assert.match(changes, /Discharge current\s+40\.00 A\s+30\.00 A/);
    await v.page.getByRole('button', { name: 'Keep editing' }).click();

    await mode('1');
    await tab('Charge');
    await v.page.click('#f-charge_current_A-undo');
    assert.equal((await current('charge')).value, 50);
    await tab('Discharge');
    await v.page.click('#f-discharge_current_A-undo');
    assert.equal((await current('discharge')).value, 40);
    await end(v);

    // And the other way: undoing Channel mode back to asynchronous.
    const w = await editor({ name: 'plain.bak', bytes: syntheticDx12Bak() });
    await w.page.getByRole('tab', { name: 'Options', exact: true }).click();
    await w.page.selectOption('#f-channel_mode', '1');
    for (const name of ['Charge', 'Discharge']) {
      await w.page.getByRole('tab', { name, exact: true }).click();
      await type(w, `f-${name.toLowerCase()}_current_A`, '40');
    }
    await w.page.getByRole('tab', { name: 'Options', exact: true }).click();
    await w.page.click('#f-channel_mode-undo');
    for (const name of ['Charge', 'Discharge']) {
      await w.page.getByRole('tab', { name, exact: true }).click();
      assert.equal(Number(await w.page.inputValue(`#f-${name.toLowerCase()}_current_A`)), 30);
    }
    await end(w);
  });

  test('starts with nothing open', async () => {
    const v = await editor();
    assert.equal(await v.page.locator('#review').isHidden(), true);
    assert.equal(await v.page.locator('table.support tbody tr').count() >= 5, true);
    assert.match(await v.page.textContent('#version') ?? '', /^Version \d+\.\d+\.\d+/);
    await end(v);
  });

  test('the DX8 defaults can be tried, but not saved as a .bak', async () => {
    const v = await editor();
    await v.page.getByRole('button', { name: 'Demo with a DX8 file' }).click();
    assert.match(await v.page.textContent('#notice') ?? '', /cannot be saved/);
    assert.equal((await names(v)).length, 10);
    await v.page.getByRole('button', { name: 'New memory' }).click();
    await v.page.getByRole('button', { name: 'Add memory' }).click();
    assert.equal((await names(v)).length, 11);
    assert.equal(await v.page.locator('#review').isDisabled(), true);
    await end(v);
  });

  test('an edit is listed for review, and the new file differs only there', async () => {
    const file = synthetic();
    const v = await editor(file);
    assert.equal(await v.page.textContent('#device'), 'DX8');
    assert.equal(await v.page.locator('#review').isDisabled(), true);
    await pick(v, 'LiPo_test');
    await type(v, 'f-capacity_mAh', '2200');
    await v.page.getByText('Was 5600').waitFor();
    assert.equal(await v.page.textContent('#review'), 'Review and save (1)');
    await v.page.click('#review');
    assert.match(await v.page.locator('#dialog tbody tr').innerText(), /LiPo_test\s+Setup: Capacity\s+5600 mAh\s+2200 mAh/);
    await v.page.getByRole('button', { name: 'Keep editing' }).click();

    const saved = await save(v);
    assert.equal(saved.name, 'mine-edited.bak');
    assert.equal(setting(saved.bytes, 1, 'capacity_mAh'), 2200);
    const at = RECORDS_OFFSET + RECORD_SIZE + FIELD_BY_KEY.get('capacity_mAh')!.offset;
    assert.ok(changedOffsets(file.bytes, saved.bytes).every((i) => i === at || i === at + 1));
    await end(v);
  });

  test('a value out of range is refused until it is corrected', async () => {
    const v = await editor(synthetic());
    await pick(v, 'LiPo_test');
    await type(v, 'f-capacity_mAh', '9999999');
    await v.page.locator('#f-capacity_mAh[aria-invalid="true"]').waitFor();
    await v.page.click('#review');
    assert.equal(await v.page.textContent('#dialog-title'), 'Some values need fixing');
    await v.page.getByRole('button', { name: 'Show me' }).click();
    assert.equal(await v.page.evaluate(() => document.activeElement?.id), 'f-capacity_mAh');
    await type(v, 'f-capacity_mAh', '3000');
    await v.page.locator('#f-capacity_mAh:not([aria-invalid])').waitFor();
    assert.equal(setting((await save(v)).bytes, 1, 'capacity_mAh'), 3000);
    await end(v);
  });

  test('"Undo" brings back the exact bytes of the file', async () => {
    const v = await editor(synthetic());
    await pick(v, 'LiPo_test');
    await type(v, 'f-capacity_mAh', '2200');
    await v.page.click('#f-capacity_mAh-undo');
    await v.page.getByText('Was 5600').waitFor({ state: 'detached' });
    await type(v, 'f-name', 'Other');
    await v.page.locator('#undo-memory').click();
    assert.equal(await v.page.textContent('#review'), 'Review and save');
    assert.equal(await v.page.locator('#review').isDisabled(), true);
    await end(v);
  });

  test('memories are renamed, copied, moved and removed', async () => {
    const v = await editor(synthetic());
    const before = await names(v);
    await pick(v, 'LiPo_test');
    await type(v, 'f-name', 'Racer 4S');
    await v.page.locator('.memories .name', { hasText: 'Racer 4S' }).waitFor();

    await v.page.click('#copy-memory');
    assert.equal(await v.page.inputValue('#new-name'), 'Racer 4S copy');
    await v.page.fill('#new-name', 'Spare');
    await v.page.getByRole('button', { name: 'Add memory' }).click();
    assert.equal((await names(v)).length, before.length + 1);

    await v.page.click('#move-memory');
    await v.page.fill('#move-to', '0');
    await v.page.getByRole('button', { name: 'Move', exact: true }).click();
    assert.equal((await names(v))[0], 'Spare');

    const saved = parseBak((await save(v)).bytes);
    assert.equal(saved.recordCount, 4);
    assert.deepEqual(saved.order.map((slot) => getDisplayName(saved, slot).name), await names(v));

    v.page.once('dialog', (d) => d.accept());
    await v.page.click('#remove-memory');
    assert.equal((await names(v)).length, before.length);
    await end(v);
  });

  test('a memory is moved by dragging it', async () => {
    const v = await editor(synthetic());
    const [first, second, third] = await names(v);
    const rows = v.page.locator('.memories li');
    const from = (await rows.nth(2).locator('.grip').boundingBox())!;
    const to = (await rows.nth(0).boundingBox())!;
    await v.page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await v.page.mouse.down();
    await v.page.mouse.move(from.x + from.width / 2, to.y + 2, { steps: 8 });
    await v.page.mouse.up();
    await v.page.waitForFunction((name) => document.querySelector('.memories .name')?.textContent === name, third);
    assert.deepEqual(await names(v), [third, first, second]);
    await end(v);
  });

  test('the charger setup is edited and saved', async () => {
    const file = synthetic();
    const v = await editor(file);
    await v.page.click('#setup');
    assert.equal(new URL(v.page.url()).hash, '#dx8/setup');
    const field = DX8_SYSTEM.find((d) => d.key === 'key_tone_volume')!;
    await v.page.locator('#s-key_tone_volume').fill('7');
    const saved = await save(v);
    assert.equal(getSystem(saved.bytes, field), 7);
    assert.ok(changedOffsets(file.bytes, saved.bytes).every((i) => i >= field.offset && i < field.offset + 2));
    await end(v);
  });

  test('the charger setup of an S6 shows its four input sources', async () => {
    const bytes = syntheticSetupBak().slice(0, 0x3a00);
    bytes.set([0xa2, 0x00, 0x01, 0x00, 0x01, 0x00]);
    const v = await editor({ name: 's6.bak', bytes });
    await v.page.click('#setup');
    await v.page.locator('#s-input1_current_A').waitFor();
    assert.equal(await v.page.locator('.sources button').count(), 4);
    await end(v);
  });

  test('a JSON export can be edited and imported again', async () => {
    const v = await editor(synthetic());
    await v.page.click('#menu-button');
    await v.page.click('#export-json');
    const json = await downloaded(v.page, () => v.page.getByRole('button', { name: 'Export', exact: true }).click());
    assert.equal(json.name, 'mine.json');
    const doc = JSON.parse(new TextDecoder().decode(json.bytes));
    const memory = doc.memories.find((m: { name: string }) => m.name === 'LiPo_test');
    memory.settings.capacity_mAh = 1300;
    await v.page.setInputFiles('#json-file', upload('mine.json', JSON.stringify(doc)));
    await v.page.locator('#dialog-title', { hasText: '1 change' }).waitFor();
    await v.page.getByRole('button', { name: 'Keep editing' }).click();
    assert.equal(setting((await save(v)).bytes, 1, 'capacity_mAh'), 1300);

    await v.page.setInputFiles('#json-file', upload('broken.json', '{"nonsense": true}'));
    await v.page.locator('#dialog-title', { hasText: 'JSON not imported' }).waitFor();
    await end(v);
  });

  test('the menu leads to the help for this page, in a new tab while a file is open', async () => {
    const v = await editor(synthetic());
    const link = v.page.locator('#help-link');
    assert.equal(await link.getAttribute('target'), '_blank');
    await v.page.click('#menu-button');
    const [help] = await Promise.all([v.context.waitForEvent('page'), link.click()]);
    await help.locator('#guide').waitFor();
    await help.close();
    assert.equal(await v.page.textContent('#filename'), 'mine.bak', 'the file stays open');
    await v.page.click('#menu-button');
    await v.page.click('#close');
    assert.equal(await link.getAttribute('target'), '');
    await v.page.click('#menu-button');
    await link.click();
    await v.page.waitForURL(/help\.html#guide$/);
    await end(v);
  });

  test('memories are copied into a backup of another charger', async () => {
    const v = await editor(synthetic());
    await v.page.click('#menu-button');
    await v.page.selectOption('#convert', '4010DUO');
    await v.page.setInputFiles('#target', upload('duo.bak', syntheticDuoBak()));
    await v.page.getByRole('button', { name: 'Add to the 4010 Duo backup' }).click();
    assert.equal(await v.page.textContent('#device'), '4010 Duo');
    assert.equal(await v.page.textContent('#filename'), 'duo.bak');
    const saved = parseBak((await save(v)).bytes);
    assert.equal(saved.charger.id, '4010DUO');
    assert.equal(saved.recordCount, 4);
    assert.ok(listRecords(saved).some((r) => r.name === 'LiPo_test'));
    await end(v);
  });

  test('a file from an unknown firmware opens view only', async () => {
    const bytes = syntheticBak();
    bytes[2] = 0x54; // older than any the tool has seen
    const v = await editor({ name: 'new.bak', bytes });
    assert.match(await v.page.textContent('#notice') ?? '', /View only/);
    assert.equal(await v.page.locator('#f-name').isDisabled(), true);
    assert.equal(await v.page.locator('#new-memory').count(), 0);
    assert.equal(await v.page.locator('#review').isDisabled(), true);
    await end(v);
  });

  test('a file from newer firmware can be edited, and says so', async () => {
    const bytes = syntheticBak();
    bytes.set([1200 & 0xff, 1200 >> 8], 2);
    const v = await editor({ name: 'new.bak', bytes });
    assert.match(await v.page.textContent('#notice') ?? '', /firmware 1\.20, newer than the editor was tried with/);
    assert.equal(await v.page.locator('#f-name').isDisabled(), false);
    await end(v);
  });

  test('a file from an unknown model shows its number to report', async () => {
    const bytes = syntheticBak();
    bytes.set([0x34, 0x12], 0);
    const v = await editor({ name: 'other.bak', bytes });
    assert.match(await v.page.textContent('#notice') ?? '', /model number 4660\).*Send us a file from this charger, with this number, to add support\./);
    assert.match(await v.page.getAttribute('#notice a', 'href') ?? '', /send\.html$/);
    await end(v);
  });

  test('a file of an unknown model with another layout is not opened, and shows its number', async () => {
    const bytes = new Uint8Array(30_000);
    bytes.set([0x34, 0x12]);
    const v = await editor();
    await v.page.setInputFiles('#file', upload('new.bak', bytes));
    await v.page.locator('#notice:not([hidden])').waitFor();
    assert.match(await v.page.textContent('#notice') ?? '', /Could not open new\.bak\..*model number is 4660\. Send us a file/);
    assert.equal(await v.page.locator('.memories').count(), 0);
    await end(v);
  });

  test('a file that is no backup is not opened', async () => {
    const v = await editor();
    await v.page.setInputFiles('#file', upload('photo.bak', new Uint8Array(100)));
    await v.page.locator('#notice:not([hidden])').waitFor();
    assert.match(await v.page.textContent('#notice') ?? '', /Could not open photo\.bak\..*not changed/);
    assert.equal(await v.page.locator('.memories').count(), 0);
    await end(v);
  });

  test('unsaved changes are not dropped without a question', async () => {
    const v = await editor(synthetic());
    await pick(v, 'LiPo_test');
    await type(v, 'f-capacity_mAh', '2200');
    let asked = '';
    v.page.once('dialog', (d) => { asked = d.message(); void d.dismiss(); });
    await v.page.click('#menu-button');
    await v.page.click('#close');
    assert.match(asked, /discard your unsaved changes/);
    assert.equal(await v.page.inputValue('#f-capacity_mAh'), '2200');
    v.page.once('dialog', (d) => void d.accept());
    await v.page.click('#menu-button');
    await v.page.click('#close');
    await v.page.locator('#file').waitFor({ state: 'attached' });
    await end(v);
  });

  test('nothing about the file but the charger model reaches the visit counter', async () => {
    const bytes = synthetic().bytes;
    bytes.set(Buffer.from('1234567890'), 0x10); // a serial number
    const v = await editor({ name: 'private-name.bak', bytes });
    assert.equal(await v.page.textContent('#serial'), 'S/N 1234567890');
    await pick(v, 'LiPo_test');
    await v.page.click('#setup');
    await v.page.waitForLoadState('networkidle');
    assert.deepEqual(v.counted.map((q) => q.get('p')), ['/', 'model/DX8/file', '/dx8/memories', '/dx8/setup']);
    assert.doesNotMatch(v.counted.join(' '), /1234567890|private-name|LiPo/);
    await end(v);
  });

  test('every tab of a memory and the setup fit a phone', async () => {
    const v = await editor(synthetic());
    await v.page.setViewportSize({ width: 360, height: 740 });
    const fits = async (where: string) => assert.equal(await v.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0, where);
    for (const tab of await v.page.getByRole('tab').allTextContents()) {
      await v.page.getByRole('tab', { name: tab, exact: true }).click();
      await fits(tab);
    }
    await v.page.click('#setup');
    await fits('setup');
    await end(v);
  });
});

describe('settings not yet worked out', () => {
  test('a Duo shows them greyed out with no value, and says how to help privately', async () => {
    const v = await editor({ name: 'duo.bak', bytes: syntheticDuoBak() });
    await v.page.click('#tab-Options');
    const row = v.page.locator('.row.gap', { hasText: 'Channel mode' });
    assert.equal(await row.locator('input').isDisabled(), true);
    assert.equal(await row.locator('input').inputValue(), 'Not known yet');
    assert.match(await v.page.getAttribute('.gap-note a', 'href') ?? '', /send\.html$/);
    await end(v);
  });
});
