// The Node-RED function that the icharger2mqtt page shows and offers as a file.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const code = readFileSync(new URL('../web/public/telegram-function.js', import.meta.url), 'utf8');
const run = new Function('msg', code) as (msg: { payload: object }) => { payload: { chatId: string; content: string } } | null;
const say = (event: object) => run({ payload: { time: 0, ...event } })?.payload.content.replace(/ \([^()]*\d{4}[^()]*\)$/, '');

test('telegram: a finished discharge shows its negative capacity', () => {
  assert.equal(say({ type: 'state', channel: 1, from: 'discharging', to: 'finished', capacity_mAh: -126, time_s: 268 }),
    'Channel 1 [🔋] discharge finished: -126 mAh in 4:28');
});

test('telegram: a double stop that goes straight to ready counts as stopped', () => {
  assert.equal(say({ type: 'state', channel: 2, from: 'charging', to: 'ready', capacity_mAh: 11, time_s: 24 }),
    'Channel 2 [⏹] charge stopped: 11 mAh in 0:24');
});

test('telegram: the charger unplugged, and events with nothing to say', () => {
  assert.equal(say({ type: 'charger_disconnected' }), '[❌] Charger disconnected');
  assert.equal(say({ type: 'memories_read' }), undefined);
  assert.equal(say({ type: 'state', channel: 1, from: 'finished', to: 'ready', capacity_mAh: 0, time_s: 0 }), undefined);
});

test('telegram: the published file holds no real chat id', () => {
  assert.match(code, /CHAT_ID = "YOUR_CHAT_ID"/);
});
