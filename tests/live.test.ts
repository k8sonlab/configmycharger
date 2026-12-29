import { test } from 'node:test';
import assert from 'node:assert/strict';
import { errorText, isKnownStatus, stateText, timeText, type Seen } from '../src/core/live.ts';
import type { ChannelStatus } from '../src/core/usb.ts';

test('time is shown as on the charger', () => {
  assert.equal(timeText(0), '0:00');
  assert.equal(timeText(75.9), '1:15');
  assert.equal(timeText(3723), '1:02:03');
});

test('an error number names its high byte, and nothing when unlisted', () => {
  assert.equal(errorText(30 << 8), 'Balance required: the balance port is unplugged');
  assert.equal(errorText(0), '');
});

test('the state of a channel follows what it does, not only its number', () => {
  const seen = (state: string) => ({ state }) as Seen;
  const at = (run: number, currentA = 0) => ({ run, currentA, error: 0, question: 0 }) as ChannelStatus;
  assert.equal(stateText(seen('ready'), at(0)), 'Ready');
  assert.equal(stateText(seen('running'), at(7, 1)), 'Charging');
  assert.equal(stateText(seen('running'), at(13, -1)), 'Discharging');
  assert.equal(stateText(seen('running'), at(17, 0.1)), 'Balancing only');
  assert.equal(stateText(seen('running'), at(14)), 'Starting');
  assert.equal(stateText(seen('running'), at(99)), 'Status 99');
  assert.equal(isKnownStatus(17), true);
  assert.equal(isKnownStatus(99), false);
});
