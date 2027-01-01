import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reference, setupReference } from '../web/reference.ts';
import { CHARGERS } from '../src/core/chargers.ts';

const of = (id: string, type: string) => reference(CHARGERS.find((c) => c.id === id)!, type as never);

test('the manual lists something sound for every charger and battery type', () => {
  for (const charger of CHARGERS) {
    for (const type of charger.types) assert.doesNotMatch(reference(charger, type) + setupReference(charger), /undefined|NaN|\[object/, `${charger.id} ${type}`);
  }
});

test('the manual shows only what the charger and battery type have', () => {
  assert.match(of('DX8', 'LiPo'), /Cell voltage<\/th><td>3.85 V to 4.35 V, default 4.20 V</);
  assert.match(of('DX8', 'LiPo'), /Storage cell voltage<\/th><td>3.70 V to 3.90 V, default 3.85 V</);
  assert.match(of('DX8', 'LiPo'), /Channel mode/);
  assert.match(of('DX8', 'LiPo'), /Type of<\/th><td>[^<]+\(shown only\)/);
  assert.doesNotMatch(of('DX8', 'LiPo'), /Trickle|Output voltage/);
  assert.match(of('DX8', 'NiMH'), /Trickle/);
  assert.match(of('DX12', 'LiPo'), /Charge current<\/th><td>0.05 A to 30.00 A \(50 A with both/);
  assert.doesNotMatch(of('S6', 'LiPo'), /Channel mode/);
  assert.doesNotMatch(of('DX8', 'LiPo'), /Fan on temperature/);
  assert.match(of('S6', 'LiPo'), /Regenerative mode<\/th><td>Off, To input<\/td>/);
  const setup = (id: string) => setupReference(CHARGERS.find((c) => c.id === id)!);
  assert.match(setup('DX8'), /Fan on temperature[\s\S]*USB PD/);
  assert.doesNotMatch(setup('S6'), /USB PD/);
  assert.match(setup('406DUO'), /Fan on temperature/);
  assert.doesNotMatch(setup('406DUO'), /USB PD|Input limit/);
});
