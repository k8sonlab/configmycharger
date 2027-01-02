import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FIELD_BY_KEY, fieldFor, formatValue } from '../src/core/fields.ts';
import { RECORDS_OFFSET, recordOffset, addMemory, batteryType, getField, moveInOrder, parseBak, setField, setName, setSystem } from '../src/core/bak.ts';
import { CHARGERS, S6, detectCharger, newerFirmware } from '../src/core/chargers.ts';
import { isKnownCharger, layoutProblems, unexpectedChanges } from '../src/core/review.ts';
import { applyCsv, exportCsv } from '../src/core/csv.ts';
import { applyJson, exportJson } from '../src/core/json.ts';
import { syntheticBak, syntheticDuoBak, syntheticDx12Bak, syntheticSetupBak } from './helpers.ts';

test('the charger is told apart by the name in the file', () => {
  assert.equal(detectCharger(syntheticBak()).id, 'DX8');
  assert.equal(detectCharger(syntheticDuoBak('406DUO')).id, '406DUO');
  assert.equal(detectCharger(syntheticDuoBak('4010DUO')).id, '4010DUO');
});

test('Duo battery type numbers are read in the Duo order', () => {
  const bytes = syntheticDuoBak();
  const type = FIELD_BY_KEY.get('battery_type')!;
  for (const [byte, name] of ['LiPo', 'LiIo', 'LiFe', 'NiMH', 'NiCd', 'Pb', 'NiZn', 'LiHV'].entries()) {
    bytes[RECORDS_OFFSET + 0x3d] = byte;
    const bak = parseBak(bytes);
    assert.equal(batteryType(bak, 0), name);
    assert.equal(formatValue(type, getField(bak, 0, type)), name);
  }
  bytes[RECORDS_OFFSET + 0x3d] = 8;
  assert.match(layoutProblems(parseBak(bytes)).join(' '), /unknown battery type/);
  assert.match(formatValue(type, getField(parseBak(bytes), 0, type)), /^Unknown/);
});

test('a Duo backup can be edited, and only its own export goes back in', () => {
  const bak = parseBak(syntheticDuoBak());
  assert.equal(isKnownCharger(bak), true);
  const json = exportJson(bak, { appVersion: 't' });
  assert.equal(JSON.parse(json).model, '4010DUO');
  setField(bak, 0, 'charge_current_A', 40);
  assert.equal(getField(bak, 0, FIELD_BY_KEY.get('charge_current_A')!), 40);
  assert.deepEqual(unexpectedChanges(parseBak(syntheticDuoBak()), bak), []);
  assert.throws(() => applyJson(parseBak(syntheticDuoBak('406DUO')), json), /does not match/);
  // Back into the same model: nothing changes, and an edited value arrives.
  const same = parseBak(syntheticDuoBak());
  assert.deepEqual(applyJson(same, exportJson(same, { appVersion: 't' })), []);
  assert.deepEqual(same.bytes, syntheticDuoBak());
  applyJson(same, exportJson(bak, { appVersion: 't' }));
  assert.equal(getField(same, 0, FIELD_BY_KEY.get('charge_current_A')!), 40);
  assert.deepEqual(same.bytes, bak.bytes);
});

test('both 406 Duo firmware builds can be edited', () => {
  for (const build of ['Dec 12 2016 11:51:14', 'Jul  9 2020 16:43:26']) assert.equal(isKnownCharger(parseBak(syntheticDuoBak('406DUO', build))), true);
});

test('a Duo with newer firmware can be edited', () => {
  const bytes = syntheticDuoBak('406DUO', 'Jan  1 2030 00:00:00');
  bytes.set([2200 & 0xff, 2200 >> 8], 2);
  const bak = parseBak(bytes);
  assert.equal(isKnownCharger(bak), true);
  assert.equal(newerFirmware(bak.charger, bytes), 2200);
});

test('a Duo with older firmware is never changed', () => {
  const bytes = syntheticDuoBak('406DUO');
  bytes.set([2107 & 0xff, 2107 >> 8], 2);
  const bak = parseBak(bytes);
  assert.equal(isKnownCharger(bak), false);
  assert.deepEqual(applyCsv(bak, exportCsv(bak)), []);
  for (const write of [
    () => setField(bak, 0, 'charge_current_A', 1),
    () => setName(bak, 1, 'x'),
    () => moveInOrder(bak, 0, 0),
    () => addMemory(bak, 0, 'x'),
  ]) assert.throws(write, /viewed but not changed/);
  assert.deepEqual(bak.bytes, bytes);
});

test('a charger profile changes limits, also for one battery type only', () => {
  const current = FIELD_BY_KEY.get('charge_current_A')!;
  const model = { fields: { charge_current_A: { max: 40, types: { NiMH: { max: 10 } } } } };
  assert.equal(fieldFor(current, 'LiPo', model).max, 40);
  assert.equal(fieldFor(current, 'NiMH', model).max, 10);
  assert.equal(fieldFor(current, 'LiPo').max, 30);
});

test('each Duo has its own limits', () => {
  const [small, big] = ['406DUO', '4010DUO'].map((id) => CHARGERS.find((c) => c.id === id)!);
  const cells = FIELD_BY_KEY.get('cells')!;
  const current = FIELD_BY_KEY.get('charge_current_A')!;
  assert.equal(fieldFor(cells, 'LiPo', small).max, 6);
  assert.equal(fieldFor(cells, 'LiPo', big).max, 10);
  assert.equal(formatValue(fieldFor(cells, 'Pb', big), 15), '15S');
  assert.equal(fieldFor(current, 'LiPo', small).max, 40);
  assert.equal(fieldFor(current, 'NiZn', big).max, 30);
});

test('Duo exports leave out the settings the model lacks, so unchecked bytes do not block an import', () => {
  const other = syntheticDuoBak('406DUO');
  other[recordOffset(1) + 0x35] = 0x01;
  const target = parseBak(other);
  assert.equal(JSON.parse(exportJson(parseBak(syntheticDuoBak('406DUO')), { appVersion: 'test' })).memories[0].settings.show_charge, undefined);
  assert.deepEqual(applyJson(target, exportJson(parseBak(syntheticDuoBak('406DUO')), { appVersion: 'test' })), []);
  assert.deepEqual(applyCsv(target, exportCsv(parseBak(syntheticDuoBak('406DUO')))), []);
});

test('the Duos read and write the NiMH settings and the temperatures where the DX8 keeps them', () => {
  const bytes = syntheticDuoBak();
  bytes[RECORDS_OFFSET + 0x3d] = 3; // NiMH on a Duo
  const bak = parseBak(bytes);
  for (const key of ['discharge_cutoff_mV', 'peak_sensitivity_mV', 'trickle']) assert.equal(JSON.parse(exportJson(bak, { appVersion: 't' })).memories.find((m: { slot: number }) => m.slot === 0).settings[key] !== undefined, true, key);
  assert.equal(JSON.parse(exportJson(bak, { appVersion: 't' })).memories.find((m: { slot: number }) => m.slot === 0).settings.allow_0V, undefined);
  const [duo406, duo4010] = ['406DUO', '4010DUO'].map((id) => CHARGERS.find((c) => c.id === id)!);
  const pack = FIELD_BY_KEY.get('discharge_cutoff_mV')!;
  assert.deepEqual([fieldFor(pack, 'NiMH', duo406).max, fieldFor(pack, 'NiMH', duo4010).max], [35000, 40000]);
  setSystem(bak, 'temp_shut_down_C', 70);
  assert.throws(() => setSystem(bak, 'temp_shut_down_C', 80));
  assert.throws(() => setSystem(bak, 'usb_pd', 1));
  assert.deepEqual(unexpectedChanges(parseBak(bytes), bak), []);
});

test('the DX12 takes its manual\'s limits', () => {
  const dx12 = CHARGERS.find((c) => c.id === 'DX12')!;
  const limit = (key: string, type: string) => fieldFor(FIELD_BY_KEY.get(key)!, type, dx12);
  assert.equal(limit('cells', 'Pb').max, 20);
  assert.equal(limit('full_charge_mV', 'LiHV').max, 4450);
  assert.equal(limit('full_charge_mV', 'LiPo').max, 4350);
  assert.equal(limit('discharge_cutoff_mV', 'NiMH').max, 50000);
  assert.equal(limit('power_voltage_mV', 'Power').max, 50000);
  assert.equal(limit('regen_voltage_limit_V', 'LiPo').max, 50);
  assert.equal(dx12.untried, undefined);
});

test('a DX12 is told by its header and takes 12 cells', () => {
  const bak = parseBak(syntheticDx12Bak());
  assert.equal(bak.charger.id, 'DX12');
  assert.equal(isKnownCharger(bak), true);
  setField(bak, 0, 'cells', 12);
  assert.deepEqual(unexpectedChanges(parseBak(syntheticDx12Bak()), bak), []);
  assert.throws(() => setField(bak, 0, 'cells', 13));
  assert.throws(() => setField(parseBak(syntheticBak()), 0, 'cells', 12));
});

test('a DX12 takes 50 A only in synchronous mode', () => {
  const bak = parseBak(syntheticDx12Bak());
  assert.throws(() => setField(bak, 0, 'charge_current_A', 40));
  setField(bak, 0, 'channel_mode', 1);
  setField(bak, 0, 'charge_current_A', 50);
  setField(bak, 0, 'discharge_current_A', 40);
  assert.throws(() => setField(bak, 0, 'discharge_current_A', 50.01));
  assert.deepEqual(unexpectedChanges(parseBak(syntheticDx12Bak()), bak), []);

  // A file with such a memory is imported whatever order its settings are in.
  for (const [out, apply] of [[exportJson(bak, { appVersion: 'test' }), applyJson], [exportCsv(bak), applyCsv]] as const) {
    const target = parseBak(syntheticDx12Bak());
    apply(target, out);
    assert.equal(getField(target, 0, FIELD_BY_KEY.get('charge_current_A')!), 50);
  }

  // Imports report the currents that leaving synchronous mode lowers, named in the file or not.
  const sync = () => parseBak(bak.bytes.slice());
  const reduced = [
    { slot: 0, column: 'channel_mode', from: '1', to: '0' },
    { slot: 0, column: 'charge_current_A', from: '50.00', to: '30.00' },
    { slot: 0, column: 'discharge_current_A', from: '40.00', to: '30.00' },
  ];
  assert.deepEqual(applyCsv(sync(), 'slot,channel_mode\n0,0\n'), reduced);
  const json = JSON.parse(exportJson(sync(), { appVersion: 'test' }));
  json.memories = [{ slot: 0, settings: { channel_mode: 0 } }];
  assert.deepEqual(applyJson(sync(), JSON.stringify(json)), reduced);
  // A current the file also sets is reported once, from what the memory held.
  assert.deepEqual(applyCsv(sync(), 'slot,channel_mode,charge_current_A\n0,0,20\n')[1], { slot: 0, column: 'charge_current_A', from: '50.00', to: '20.00' });

  setField(bak, 0, 'channel_mode', 0);
  assert.equal(getField(bak, 0, FIELD_BY_KEY.get('charge_current_A')!), 30);
  assert.equal(getField(bak, 0, FIELD_BY_KEY.get('discharge_current_A')!), 30);

  const dx8 = parseBak(syntheticBak());
  setField(dx8, 0, 'channel_mode', 1);
  assert.throws(() => setField(dx8, 0, 'charge_current_A', 40));
});

test('only the DX12 takes a regen voltage limit of 50 V', () => {
  const bak = parseBak(syntheticDx12Bak());
  setField(bak, 0, 'regen_voltage_limit_V', 50);
  assert.deepEqual(unexpectedChanges(parseBak(syntheticDx12Bak()), bak), []);
  assert.throws(() => setField(bak, 0, 'regen_voltage_limit_V', 50.1));
  assert.throws(() => setField(parseBak(syntheticBak()), 0, 'regen_voltage_limit_V', 36.6));
});

test('a DX12 with another header version is never written as a DX12', () => {
  const bytes = syntheticDx12Bak();
  bytes[2] = 0x54; // an older version
  assert.equal(isKnownCharger(parseBak(bytes)), false);
});

test('the DX12 charger setup has its own power limits', () => {
  const bytes = syntheticSetupBak();
  bytes.set([0x0e, 0x76], 0);
  const bak = parseBak(bytes);
  setSystem(bak, 'ch1_charge_power_W', 1200);
  setSystem(bak, 'ch1_discharge_power_W', 50);
  assert.throws(() => setSystem(bak, 'ch1_charge_power_W', 1201));
  assert.throws(() => setSystem(parseBak(syntheticSetupBak()), 'ch1_discharge_power_W', 50));
  assert.deepEqual(unexpectedChanges(parseBak(bytes), bak), []);
});

test('a DX6 is told by its worked-out header, takes 6 cells and 32 A, and is listed as supported', () => {
  const bytes = syntheticSetupBak();
  bytes.set([0xd2, 0x75], 0);
  const bak = parseBak(bytes);
  assert.equal(bak.charger.id, 'DX6');
  assert.equal(bak.charger.untried, undefined);
  assert.equal(isKnownCharger(bak), true);
  setField(bak, 0, 'cells', 6);
  setField(bak, 0, 'charge_current_A', 32);
  setSystem(bak, 'ch1_charge_power_W', 900);
  assert.throws(() => setField(bak, 0, 'cells', 7));
  assert.throws(() => setSystem(bak, 'ch1_charge_power_W', 901));
  assert.throws(() => setField(parseBak(syntheticBak()), 0, 'charge_current_A', 32));
});

test('an S6 is told by its header: a shorter file, 32 memories, 6 cells, 40 A and one channel', () => {
  const bytes = syntheticBak().slice(0, 0x3a00);
  bytes.set([0xa2, 0x00, 0x01, 0x00, 0x01, 0x00]);
  const bak = parseBak(bytes);
  assert.equal(bak.charger.id, 'S6');
  assert.deepEqual(bak.warnings, []);
  assert.deepEqual(layoutProblems(bak), []);
  assert.equal(isKnownCharger(bak), true);
  assert.equal(bak.charger.untried, undefined);
  assert.deepEqual([bak.charger.usb?.write, bak.charger.usb?.start, bak.charger.usb?.startBy], [[2103], [2103], undefined]);
  const slot = bak.order.find((s) => batteryType(bak, s) === 'LiPo')!;
  setField(bak, slot, 'charge_current_A', 40);
  assert.throws(() => setField(bak, slot, 'charge_current_A', 41));
  assert.throws(() => setField(bak, slot, 'cells', 7));
  assert.throws(() => setField(bak, slot, 'regen_mode', 2));
  assert.throws(() => setField(bak, slot, 'channel_mode', 1));
  while (bak.recordCount < 32) addMemory(bak, slot, 'copy');
  assert.throws(() => addMemory(bak, slot, 'one more'), /at most 32/);
  assert.deepEqual(unexpectedChanges(parseBak(bytes), bak), []);
});

test('an S6 file that lists more than 32 memories, or one beyond its end, is refused', () => {
  const bytes = syntheticBak().slice(0, 0x3a00);
  bytes.set([0xa2, 0x00, 0x01, 0x00, 0x01, 0x00]);
  const many = Uint8Array.from(bytes);
  many[0x0a00] = 33;
  assert.throws(() => parseBak(many), /exceeds 32/);
  const past = Uint8Array.from(bytes);
  past[0x0a02] = 40; // the file has room for slots 0 to 39
  assert.match(layoutProblems(parseBak(past)).join(), /beyond the end/);
});

test('the S6 charger setup sits two bytes below the DX8 places, and holds nothing it does not have', () => {
  const at = (key: string) => S6.system!.find((d) => d.key === key);
  assert.equal(at('fan_off_delay_min')!.offset, 0x208);
  assert.equal(at('input1_low_voltage_V')!.offset, 0x22e);
  assert.equal(at('usb_pd'), undefined);
  // Four input sources of 18 bytes, as on the DX8.
  for (const n of [1, 2, 3, 4]) {
    assert.equal(at(`input${n}_low_voltage_V`)!.offset, 0x22e + (n - 1) * 18);
    assert.equal(at(`input${n}_current_A`)!.max, 45);
    assert.equal(at(`input${n}_regen_current_A`)!.max, 45);
  }
  assert.equal(at('input4_regen_capacity_mAh')!.offset + 4, 0x276);
  assert.deepEqual([at('temp_unit')!.offset, at('done_beep_length')!.offset, at('language')!.offset], [0x200, 0x214, 0x226]);
  assert.ok(S6.system!.every((d) => d.writable));
});

test('the Duos offer storage cycle modes for NiMH and NiCd, and the 4010 balances over charge to 50 mV', () => {
  const [duo406, duo4010, dx8] = ['406DUO', '4010DUO', 'DX8'].map((id) => CHARGERS.find((c) => c.id === id)!);
  const mode = FIELD_BY_KEY.get('cycle_mode')!;
  for (const type of ['NiMH', 'NiCd']) {
    for (const duo of [duo406!, duo4010!]) assert.equal(fieldFor(mode, type, duo).max, 5);
    assert.equal(fieldFor(mode, type, dx8!).max, 3);
  }
  assert.equal(fieldFor(mode, 'Pb', duo4010!).max, 3);
  const over = FIELD_BY_KEY.get('balance_over_charge_mV')!;
  assert.equal(fieldFor(over, 'LiPo', duo4010!).max, 50);
});

test('every setting a Duo lacks is listed as a gap, and no other charger lists one it can edit', () => {
  for (const id of ['406DUO', '4010DUO']) {
    const duo = CHARGERS.find((c) => c.id === id)!;
    for (const [key, f] of Object.entries(duo.fields)) {
      // The five Show switches share one row.
      if (f.absent) assert.ok(duo.gaps!.some((g) => g.label === (key.startsWith('show_') ? 'Programs shown on the charger' : FIELD_BY_KEY.get(key)!.label)), key);
    }
    assert.equal(duo.setupGaps!.some((g) => duo.system!.some((d) => d.section === g.where && d.label === g.label)), false);
  }
});

test('a DX file with newer firmware can be edited, with an older one or another hardware it cannot', () => {
  const at = (version: number, hardware = 0xe8) => {
    const b = syntheticBak();
    b.set([version & 0xff, version >> 8, hardware], 2);
    return parseBak(b);
  };
  for (const [version, known, newer] of [[1109, true, null], [1200, true, 1200], [1108, false, null], [0x8000, false, null]] as const) {
    const bak = at(version);
    assert.equal(isKnownCharger(bak), known, String(version));
    assert.equal(newerFirmware(bak.charger, bak.bytes), newer, String(version));
  }
  assert.equal(isKnownCharger(at(1200, 0xe9)), false);
});
