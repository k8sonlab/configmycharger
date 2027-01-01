import assert from 'node:assert/strict';
import { test } from 'node:test';
import { batteryType, parseBak, setField, type Bak } from '../src/core/bak.ts';
import { CHARGERS } from '../src/core/chargers.ts';
import { modifyPlan, type ModifyPlan } from '../src/core/modify.ts';
import type { ChannelStatus } from '../src/core/usb.ts';
import { syntheticSetupBak } from './helpers.ts';

/** A LiPo memory of 3 cells: 2 A charge, 1 A discharge to 3.3 V, storage 3.85 V. */
function lipo(more: [string, number][] = []): { bak: Bak; slot: number } {
  const bak = parseBak(syntheticSetupBak());
  const slot = bak.order.find((s) => batteryType(bak, s) === 'LiPo')!;
  for (const [key, value] of [['cells', 3], ['channel_mode', 0], ['charge_current_A', 2], ['discharge_current_A', 1], ['discharge_cutoff_mV', 3300], ['storage_mV', 3850], ['regen_mode', 0], ...more] as [string, number][]) {
    setField(bak, slot, key, value);
  }
  return { bak, slot };
}
const at = (currentA: number): ChannelStatus => ({ run: currentA > 0 ? 7 : 13, currentA, outputV: 11.4, cellsMV: [3800, 3800, 3800] } as ChannelStatus);
const plan = (p: ModifyPlan | string) => { assert.ok(typeof p !== 'string', String(p)); return p; };

test('Modify: a charge keeps its voltage, and a discharge may end higher than the memory, never lower', () => {
  const { bak, slot } = lipo();
  const charge = plan(modifyPlan(bak, slot, 'charge', at(1.5)));
  assert.deepEqual([charge.direction, charge.max, charge.mv, charge.floorMV, charge.ceilingMV, charge.cells], ['charge', 2, 4200, 4200, 4200, 3]);
  const discharge = plan(modifyPlan(bak, slot, 'discharge', at(-0.9)));
  assert.deepEqual([discharge.max, discharge.mv, discharge.floorMV], [1, 3300, 3300]);
  assert.ok(discharge.ceilingMV > 3300);
});

test('Modify: storage takes the current of the direction it runs in', () => {
  const { bak, slot } = lipo();
  const up = plan(modifyPlan(bak, slot, 'storage', at(1.5)));
  const down = plan(modifyPlan(bak, slot, 'storage', at(-0.9)));
  assert.deepEqual([up.direction, up.max, up.mv, up.ceilingMV], ['charge', 2, 3850, 3850]);
  assert.deepEqual([down.direction, down.max, down.mv, down.ceilingMV], ['discharge', 1, 3850, 3850]);
});

test('Modify: a regen output goes by the memory\u2019s regenerative limits', () => {
  const { bak, slot } = lipo([['regen_mode', 2], ['regen_voltage_limit_V', 13.5], ['regen_current_limit_A', 5]]);
  const out = plan(modifyPlan(bak, slot, 'output', at(4.9)));
  assert.deepEqual([out.direction, out.max, out.mv, out.floorMV, out.ceilingMV, out.cells], ['output', 5, 13500, 2000, 13500, 1]);
});

test('Modify: the battery and the status of the run have to fit', () => {
  const { bak, slot } = lipo();
  assert.match(modifyPlan(bak, slot, 'charge', { ...at(1), cellsMV: [3800, 3800] }) as string, /shows 2 cells/);
  assert.match(modifyPlan(bak, slot, 'charge', { ...at(1), cellsMV: [4500, 3900, 3200] }) as string, /Cell 1 reads 4\.50 V/);
  setField(bak, slot, 'cells', 1);
  assert.match(modifyPlan(bak, slot, 'charge', { ...at(1), outputV: 3.8, cellsMV: [1900, 1900] }) as string, /shows 2 cells, but this memory is for 1/);
  setField(bak, slot, 'cells', 4);
  assert.match(modifyPlan(bak, slot, 'charge', { ...at(1), cellsMV: [] }) as string, /does not fit a LiPo battery with 4 cells/);
  setField(bak, slot, 'cells', 3);
  assert.match(modifyPlan(bak, slot, 'charge', { ...at(1), run: 38 }) as string, /not charging/);
});

test('Modify: refused without the memory, the direction or the regenerative mode that it needs', () => {
  const { bak, slot } = lipo();
  assert.match(modifyPlan(bak, slot, 'output', at(1)) as string, /does not discharge into the other channel/);
  assert.match(modifyPlan(bak, slot, 'charge', at(-1)) as string, /not charging/);
  assert.match(modifyPlan(bak, slot, 'discharge', at(1)) as string, /not discharging/);
  setField(bak, slot, 'cells', 0);
  assert.match(modifyPlan(bak, slot, 'charge', { ...at(1), cellsMV: [] }) as string, /number of cells/);
  assert.equal(plan(modifyPlan(bak, slot, 'charge', { ...at(1), cellsMV: [] }, 3)).cells, 3);
});

test('Modify: a setting the model does not have is ignored, whatever its bytes hold', () => {
  const { bak, slot } = lipo([['channel_mode', 1]]);
  assert.match(modifyPlan(bak, slot, 'charge', at(1.5)) as string, /synchronous/);
  const s6 = { ...bak, charger: CHARGERS.find((c) => c.id === 'S6')! };
  assert.equal(plan(modifyPlan(s6, slot, 'charge', at(1.5))).max, 2);
});
