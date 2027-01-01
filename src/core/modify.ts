// What may be changed on a channel that runs, and within what. Browser-safe, no Node-only APIs.
//
// The charger does not tell which memory or program a channel runs, so the person says it. changeLimits() then changes
// nothing unless the charger reports the current and the voltage of that memory, so a wrong choice is refused.

import { batteryType, getField, type Bak } from './bak.ts';
import { FIELD_BY_KEY, VOLTAGES, appliesTo, fieldFor, type BatteryType } from './fields.ts';
import { canBeStarted, planStart } from './start.ts';
import type { ChannelStatus } from './usb.ts';

/** `output`: the channel that takes the energy of a regenerative discharge on the other one. */
export type RunKind = 'charge' | 'storage' | 'discharge' | 'output';
export const RUN_NAME: Readonly<Record<RunKind, string>> = { charge: 'Charge', storage: 'Storage', discharge: 'Discharge', output: 'Regen output (the other channel discharges into this one)' };

export interface ModifyPlan {
  direction: 'charge' | 'discharge' | 'output';
  now: number; // the current limit in A
  max: number; // the current saved in the memory
  mv: number; // the voltage now: of each cell, or for the output of the whole channel
  floorMV: number; // equal to ceilingMV where the voltage is not changed
  ceilingMV: number;
  cells: number;
  minV: number; // what the channel must not pass, downwards
  maxV: number; // and upwards
}

/**
 * What can be changed on a channel that shows `now`, if it runs `slot` as `kind`; or why nothing can. `cells` is
 * the number a start from the page counted, where the memory says Auto.
 */
export function modifyPlan(bak: Bak, slot: number, kind: RunKind, now: ChannelStatus, cells = 0): ModifyPlan | string {
  if (!canBeStarted(bak, slot)) return 'Only runs of a lithium memory can be changed from here';
  // A setting the model does not have is taken as 0, as in planStart(): its bytes may hold anything.
  const value = (key: string) => (appliesTo(FIELD_BY_KEY.get(key)!, batteryType(bak, slot), bak.charger) ? getField(bak, slot, FIELD_BY_KEY.get(key)!) : 0);
  if (value('channel_mode') !== 0) return 'This memory uses both channels together (synchronous). Change it on the charger';
  const type = batteryType(bak, slot) as BatteryType;
  if (kind === 'output') {
    if (value('regen_mode') !== 2) return 'This memory does not discharge into the other channel';
    if (now.currentA === 0) return 'No current flows on this channel';
    const mv = Math.round(value('regen_voltage_limit_V') * 1000);
    const max = value('regen_current_limit_A');
    const { min } = fieldFor(FIELD_BY_KEY.get('regen_voltage_limit_V')!, type, bak.charger);
    return { direction: 'output', now: max, max, mv, floorMV: Math.round(min! * 1000), ceilingMV: mv, cells: 1, minV: 0, maxV: (mv * 1.02) / 1000 + 0.5 };
  }
  const direction = kind !== 'storage' ? kind : now.currentA > 0 ? 'charge' : 'discharge';
  if (now.run !== (direction === 'charge' ? 7 : 13) || (direction === 'charge' ? now.currentA <= 0 : now.currentA >= 0)) return `This channel is not ${direction === 'charge' ? 'charging' : 'discharging'}`;
  const plan = planStart(bak, slot, direction, now);
  const count = cells || plan.cells;
  if (!count) return 'The number of cells is not known. Connect a balance lead, or change it on the charger';
  const key = kind === 'storage' ? 'storage_mV' : kind === 'charge' ? 'full_charge_mV' : 'discharge_cutoff_mV';
  const mv = value(key);
  const max = value(direction === 'charge' ? 'charge_current_A' : 'discharge_current_A');
  const range = VOLTAGES.discharge[type]!, top = VOLTAGES.charge[type]!.max + 50;
  // The registers cannot tell a memory for another number of cells apart, so the battery has to fit it.
  const lead = now.cellsMV;
  if (lead.length > 0 && lead.length !== count) return `The balance lead shows ${lead.length} cell${lead.length > 1 ? 's' : ''}, but this memory is for ${count}`;
  // The average can hide a cell that is far off.
  const off = lead.findIndex((mV) => mV < range.min || mV > top);
  if (off >= 0) return `Cell ${off + 1} reads ${(lead[off]! / 1000).toFixed(2)} V, which does not fit a ${type} battery`;
  const cell = (now.outputV * 1000) / count;
  if (cell < range.min || cell > top) return `${now.outputV.toFixed(2)} V does not fit a ${type} battery with ${count} cell${count > 1 ? 's' : ''}`;
  // Only the voltage a discharge ends at may be changed, and never to below the memory's.
  return {
    direction, now: max, max, mv, floorMV: mv, ceilingMV: kind === 'discharge' ? range.max : mv, cells: count,
    minV: direction === 'charge' ? 0 : (count * (range.min - 100)) / 1000,
    maxV: (count * top) / 1000,
  };
}
