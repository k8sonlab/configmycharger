// The ESP32 bridge's C code against the same fake charger as the web editor. Needs gcc; skipped without one.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OUTPUT, generate } from '../scripts/esp32-fields.ts';
import { UsbCharger, listWith } from '../src/core/usb.ts';
import { batteryType, getDisplayName, getField, parseBak, recordOffset } from '../src/core/bak.ts';
import { DX8, S6 } from '../src/core/chargers.ts';
import { FIELDS, appliesTo, fieldFor, findOption } from '../src/core/fields.ts';
import { DX8_SYSTEM, getSystem } from '../src/core/system.ts';
import { firmwareText } from '../src/core/usb.ts';
import { FakeCharger, s6 } from './fake-charger.ts';
import { captureCharger, type Capture } from '../src/core/capture.ts';

test('the generated tables of the ESP32 bridge match src/core', () => {
  assert.equal(readFileSync(OUTPUT, 'utf8'), generate(), 'run: npm run esp32:fields');
});

const esp32 = fileURLToPath(new URL('../esp32', import.meta.url));
const skip = spawnSync('gcc', ['--version']).status !== 0 && 'no gcc';

interface Message { topic: string; payload: string; retain: boolean }

async function withBridge(work: (charger: FakeCharger, run: (command: string) => Promise<{ ok: boolean; messages: Message[]; answer: string }>) => Promise<void>, charger = new FakeCharger()) {
  const dir = mkdtempSync(join(tmpdir(), 'bridge-'));
  const binary = join(dir, 'host');
  const core = join(esp32, 'main/core');
  execFileSync('gcc', ['-std=gnu11', '-Wall', '-Wextra', '-I', core, join(core, 'charger.c'), join(core, 'bridge.c'), join(core, 'capture.c'), join(esp32, 'test/host.c'), '-lm', '-o', binary]);
  const child = spawn(binary, { stdio: ['pipe', 'pipe', 'inherit'] });
  let messages: Message[] = [];
  let ok = true;
  let answer = '';
  let done: (() => void) | null = null;
  let waiting = false;
  let pending = '';
  let queue = Promise.resolve();
  const handle = async (line: string) => {
    if (line === '?') { waiting = true; done?.(); return; }
    if (line === 'D') charger.drain();
    else if (line === 'R') {
      const reply = await charger.receive();
      child.stdin.write(reply ? `${Buffer.from(reply).toString('hex')}\n` : '-\n');
    } else if (line.startsWith('S ')) await charger.send(Uint8Array.from(Buffer.from(line.slice(2), 'hex')));
    else if (line.startsWith('B ')) ok = line === 'B 1';
    else if (line.startsWith('A ')) answer = line.slice(2);
    else if (line.startsWith('P ')) {
      const [, retain, topic, ...rest] = line.split(' ');
      messages.push({ topic: topic!, payload: rest.join(' '), retain: retain === '1' });
    }
  };
  child.stdout.on('data', (data: Buffer) => {
    const lines = (pending + data.toString()).split('\n');
    pending = lines.pop()!;
    for (const line of lines) queue = queue.then(() => handle(line));
  });
  const ready = () => new Promise<void>((resolve) => { if (waiting) resolve(); else done = resolve; });
  try {
    await work(charger, async (command) => {
      await ready();
      messages = [];
      ok = true;
      answer = '';
      waiting = false;
      done = null;
      child.stdin.write(`${command}\n`);
      await ready();
      return { ok, messages, answer };
    });
  } finally {
    child.kill();
    rmSync(dir, { recursive: true, force: true });
  }
}

const last = (messages: Message[], topic: string) => messages.filter((m) => m.topic === topic).at(-1)?.payload;
const json = (messages: Message[], topic: string) => JSON.parse(last(messages, topic) ?? assert.fail(`no ${topic}`));

test('the bridge tells the states and alerts of a channel', { skip }, () => withBridge(async (charger, run) => {
  await run('attach');
  let { messages } = await run('poll');
  assert.equal(json(messages, 'charger').model, 'DX8');
  assert.equal(json(messages, 'charger').firmware, firmwareText(1109));
  assert.equal(last(messages, 'ch/1/state'), 'ready');
  assert.deepEqual(json(messages, 'ch/1/alert'), { active: false });
  assert.equal(json(messages, 'ch/1/live').input_V, 11.292);
  assert.equal(json(messages, 'ch/1/live').cells, 0);
  assert.equal(json(messages, 'ch/1/live').control, null);

  charger.input.set(0x100 + 55, 7);
  charger.input.set(0x100 + 4, 250);
  charger.input.set(0x100 + 11, 3912);
  ({ messages } = await run('poll'));
  assert.equal(last(messages, 'ch/1/state'), 'charging');
  assert.deepEqual(json(messages, 'ch/1/live').cells_V, [3.912]);
  assert.equal(json(messages, 'ch/1/live').cells, 1);
  for (const [number, name] of [[3, 'O.CC'], [2, 'B.CV'], [4, 'C.CP'], [1, 'O.CV'], [9, 'O.AP'], [12, 'O.PC'], [13, null], [0, null]] as const) {
    charger.input.set(0x100 + 54, number);
    const live = json((await run('poll')).messages, 'ch/1/live');
    assert.deepEqual([live.control_status, live.control], [number, name]);
  }
  assert.equal(json(messages, 'events').to, 'charging');

  charger.input.set(0x100 + 55, 17);
  charger.input.set(0x100 + 4, 0);
  ({ messages } = await run('poll'));
  assert.equal(last(messages, 'ch/1/state'), 'balancing');

  charger.input.set(0x100 + 55, 40);
  charger.input.set(0x100 + 7, 1234);
  ({ messages } = await run('poll'));
  assert.equal(last(messages, 'ch/1/state'), 'finished');
  assert.equal(json(messages, 'ch/1/alert').capacity_mAh, 1234);

  charger.input.set(0x100 + 55, 41);
  charger.input.set(0x100 + 56, 1280);
  ({ messages } = await run('poll'));
  assert.deepEqual(json(messages, 'ch/1/alert'), { active: true, type: 'error', code: 1280, text: 'Low battery voltage' });
  assert.equal(json(messages, 'events').text, 'Low battery voltage');

  charger.ask(1, 18);
  ({ messages } = await run('poll'));
  assert.equal(json(messages, 'ch/1/alert').number, 18);

  charger.input.set(0x100 + 55, 7);
  charger.input.set(0x100 + 4, 100);
  await run('poll');
  ({ messages } = await run('detach'));
  assert.equal(last(messages, 'ch/1/state'), 'offline');
  assert.equal(json(messages, 'ch/1/alert').type, 'connection_lost');
  assert.equal(charger.writes.length, 0, 'polling writes nothing');
}));

test('the bridge gives up on a silent charger and says so', { skip }, () => withBridge(async (charger, run) => {
  await run('attach');
  await run('poll');
  charger.silent = true;
  let result = await run('poll');
  assert.equal(json(result.messages, 'charger').responding, false);
  for (let i = 0; i < 4; i++) result = await run('poll');
  assert.equal(result.ok, false);
  assert.equal(last(result.messages, 'ch/1/state'), 'offline');
}));

test('the bridge reads the memories as the web editor does, and only selects them', { skip }, () => withBridge(async (charger, run) => {
  await run('attach');
  const { ok, messages } = await run('memories');
  assert.ok(ok, last(messages, 'events'));
  const bak = parseBak(charger.bak, DX8);
  assert.deepEqual(json(messages, 'memories').map((m: { slot: number }) => m.slot), bak.order);
  for (const slot of bak.order) {
    const m = json(messages, `memory/${slot}`);
    assert.equal(m.name, getDisplayName(bak, slot).name);
    assert.equal(m.type, batteryType(bak, slot));
    for (const d of FIELDS) {
      if (d.key === 'battery_type' || !appliesTo(d, m.type, DX8) || fieldFor(d, m.type, DX8).unmapped) continue;
      const own = fieldFor(d, m.type, DX8);
      const value = getField(bak, slot, d);
      const expected = findOption(own, value)?.label ?? (value === 0 && own.zeroMeans ? own.zeroMeans : Number(value.toFixed(own.decimals)));
      assert.equal(m.settings[d.key], expected, `${d.key} of memory ${slot}`);
    }
  }
  const setup = json(messages, 'setup').settings;
  for (const d of DX8_SYSTEM) {
    const value = getSystem(charger.bak, d);
    assert.equal(setup[d.key], d.options?.find((o) => o.value === value)?.label ?? (value === 0 && d.zeroMeans ? d.zeroMeans : Number(value.toFixed(d.decimals))), d.key);
  }
  assert.equal(last(messages, 'memory/63'), '', 'a free slot is cleared');
  assert.ok(charger.writes.every(([address]) => address === 0x8001), 'only the memory selection is written');
  assert.equal(charger.selected, 2, 'the selection is put back');
}));

test('the bridge reads an S6 with its one channel, its six cells and its shorter setup and list', { skip }, () => withBridge(async (charger, run) => {
  await run('announce');
  await run('attach');
  charger.input.set(0x100 + 55, 7);
  charger.input.set(0x100 + 4, 250);
  charger.input.set(0x100 + 11, 3912);
  for (let r = 17; r < 27; r++) charger.input.set(0x100 + r, 3904); // what an S6 holds past its 6th cell
  let { messages, ok } = await run('poll');
  assert.ok(ok);
  assert.equal(json(messages, 'charger').model, 'S6');
  assert.equal(json(messages, 'charger').memoriesSupported, true);
  assert.equal(last(messages, 'ch/1/state'), 'charging');
  assert.deepEqual(json(messages, 'ch/1/live').cells_V, [3.912]);
  assert.equal(json(messages, 'ch/1/live').balancing, false);
  charger.input.set(0x100 + 30, 1); // past the three registers of six cells
  assert.equal(json((await run('poll')).messages, 'ch/1/live').balancing, false);
  charger.input.set(0x100 + 29, 1);
  assert.equal(json((await run('poll')).messages, 'ch/1/live').balancing, true);
  charger.input.set(0x100 + 29, 0);
  // What an earlier charger, or the start of the bridge, left of a channel 2 is removed, and no more is said of one.
  assert.deepEqual(messages.filter((m) => m.topic.startsWith('ch/2/')).map((m) => [m.topic, m.payload, m.retain]), [['ch/2/state', '', true], ['ch/2/alert', '', true]]);

  charger.input.set(0x100 + 55, 0);
  charger.input.set(0x100 + 4, 0);
  ({ messages } = await run('poll'));
  assert.equal(last(messages, 'ch/1/state'), 'ready');
  assert.ok(messages.every((m) => !m.topic.startsWith('ch/2/')));

  ({ ok, messages } = await run('memories'));
  assert.ok(ok, last(messages, 'events'));
  const order = [...charger.bak.subarray(0x0a02, 0x0a02 + charger.bak[0x0a00]!)];
  assert.deepEqual(json(messages, 'memories').map((m: { slot: number }) => m.slot), order);
  const setup = json(messages, 'setup').settings;
  assert.deepEqual(Object.keys(setup), S6.system!.map((d) => d.key));
  assert.equal(charger.selected, 2, 'the selection is put back');
  assert.ok(charger.writes.every(([address]) => address === 0x8001), 'only the memory selection is written');

  ({ messages } = await run('cmd stop 2'));
  assert.match(json(messages, 'events').message, /one channel/);
  charger.input.set(0x100 + 55, 7);
  charger.input.set(0x100 + 4, 250);
  await run('poll');
  const before = charger.writes.length;
  ({ messages } = await run('cmd stop 1'));
  assert.equal(json(messages, 'events').ok, true, json(messages, 'events').message);
  assert.equal(last(messages, 'ch/1/state'), 'stopped');
  ({ messages } = await run('cmd clear 1'));
  assert.equal(json(messages, 'events').ok, true, json(messages, 'events').message);
  assert.equal(last(messages, 'ch/1/state'), 'ready');
  assert.deepEqual(charger.writes.slice(before).filter(([address]) => address === 0x8004), [[0x8004, 0], [0x8004, 0]], 'stop, then clear');
  assert.ok(charger.writes.slice(before).every(([address, value]) => address !== 0x8002 || value === 0), 'only channel 1 is selected');

  ({ messages } = await run('detach'));
  assert.equal(last(messages, 'ch/1/state'), 'offline');
  assert.ok(messages.every((m) => !m.topic.startsWith('ch/2/')));
}, s6()));

test('the bridge refuses channel 2 of an S6 also before its first poll', { skip }, async () => {
  for (const command of ['stop', 'clear']) {
    await withBridge(async (charger, run) => {
      await run('attach');
      const { messages } = await run(`cmd ${command} 2`);
      assert.match(json(messages, 'events').message, /one channel/);
      assert.equal(charger.writes.length, 0);
    }, s6());
  }
});

test('a second read of the memories sends only what changed', { skip }, () => withBridge(async (charger, run) => {
  const kept = (messages: Message[]) => messages.map((m) => m.topic).filter((t) => t === 'setup' || t.startsWith('memor'));
  await run('attach');
  const first = await run('memories');
  assert.ok(first.ok, last(first.messages, 'events'));
  assert.equal(kept(first.messages).length, 2 + 64);

  const again = await run('memories');
  assert.ok(again.ok, last(again.messages, 'events'));
  assert.deepEqual(kept(again.messages), []);
  assert.equal(json(again.messages, 'events').type, 'memories_read');

  // A renamed memory goes out again, with the list that holds its name. The name is at byte 2.
  const slot = parseBak(charger.bak, DX8).order[0]!;
  const record = recordOffset(slot);
  charger.bak.set([90, 90, 0], record + 2);
  const changed = await run('memories');
  assert.deepEqual(kept(changed.messages), [`memory/${slot}`, 'memories']);
}));

test('the bridge leaves the memories alone while a channel is in use', { skip }, () => withBridge(async (charger, run) => {
  await run('attach');
  charger.input.set(0x200 + 55, 7);
  charger.input.set(0x200 + 4, 100);
  const { ok, messages } = await run('memories');
  assert.equal(ok, false);
  assert.equal(json(messages, 'events').type, 'memories_failed');
  assert.equal(charger.writes.length, 0);
}));

test('the bridge asks again for an answer that got lost while it read the memories', { skip }, () => withBridge(async (charger, run) => {
  await run('attach');
  await run('poll');
  charger.dropped = [charger.requests + 12];
  const { ok, messages } = await run('memories');
  assert.ok(ok, last(messages, 'events'));
  assert.equal(charger.selected, 2);
}));

test('a finished charge is not an alert any more once the charger is unplugged', { skip }, () => withBridge(async (charger, run) => {
  await run('attach');
  charger.input.set(0x100 + 55, 40);
  await run('poll');
  const { messages } = await run('detach');
  assert.deepEqual(json(messages, 'ch/1/alert'), { active: false });
}));

test('an error code is told with the message of the manual, where it has one', { skip }, () => withBridge(async (charger, run) => {
  await run('attach');
  for (const [code, text] of [[0x0f00, 'Battery polarity reversed'], [0x2000, 'AD watchdog error'], [0x0e00, undefined], [0x7f00, undefined]] as const) {
    charger.input.set(0x100 + 55, 0);
    await run('poll');
    charger.input.set(0x100 + 55, 41);
    charger.input.set(0x100 + 56, code);
    const { messages } = await run('poll');
    assert.equal(json(messages, 'ch/1/alert').text, text, String(code));
  }
}));

test('a channel that starts during the memory read gets no further selection', { skip }, () => withBridge(async (charger, run) => {
  await run('attach');
  charger.onSelect = () => { charger.input.set(0x200 + 55, 7); charger.input.set(0x200 + 4, 100); };
  const { ok, messages } = await run('memories');
  assert.equal(ok, false);
  assert.equal(json(messages, 'events').type, 'memories_failed');
  assert.equal(charger.writes.length, 1, 'the selection is not put back while a channel runs');
}));

test('the bridge selects nothing when the selected memory is not a memory', { skip }, () => withBridge(async (charger, run) => {
  await run('attach');
  charger.selected = 0x8000;
  const { ok, messages } = await run('memories');
  assert.equal(ok, false);
  assert.equal(json(messages, 'events').type, 'memories_failed');
  assert.equal(charger.writes.length, 0);
}));

test('the bridge clears the alerts an earlier run left on the server', { skip }, () => withBridge(async (_charger, run) => {
  const { messages } = await run('announce');
  assert.deepEqual(json(messages, 'ch/1/alert'), { active: false });
  assert.deepEqual(json(messages, 'ch/2/alert'), { active: false });
}));

test('a channel that can no longer be read goes offline, also when the other one answers', { skip }, () => withBridge(async (charger, run) => {
  await run('attach');
  charger.input.set(0x200 + 55, 7);
  charger.input.set(0x200 + 4, 100);
  await run('poll');
  charger.muted = 2;
  const seen: Message[] = [];
  for (let i = 0; i < 6; i++) seen.push(...(await run('poll')).messages);
  assert.equal(last(seen, 'ch/1/state'), 'offline');
  assert.equal(last(seen, 'ch/2/state'), 'offline');
  assert.equal(json(seen, 'ch/2/alert').type, 'connection_lost');
  assert.equal(seen.filter((m) => m.topic === 'ch/1/state').length, 1, 'no flapping');
}));

test('reading the memories does not send live values more often than the polls', { skip }, () => withBridge(async (charger, run) => {
  await run('attach');
  await run('poll');
  const live = (messages: Message[]) => messages.filter((m) => m.topic === 'ch/1/live').length;
  assert.equal(live((await run('memories')).messages), 0, 'right after a poll');
  await run('wait 1000');
  assert.equal(live((await run('memories')).messages), 1, 'once the interval has passed');
}));

const result = (messages: Message[]) => JSON.parse(messages.filter((m) => m.topic === 'events').map((m) => m.payload).filter((p) => p.includes('"type":"command"')).at(-1) ?? assert.fail('no answer'));
const orders = (charger: FakeCharger) => charger.writes.filter(([address]) => address === 0x8004).map(([, value]) => value);
const run7 = (charger: FakeCharger, channel: number) => { charger.input.set(channel * 0x100 + 55, 7); charger.input.set(channel * 0x100 + 4, 100); };

test('the stop command stops the one channel, and only once', { skip }, () => withBridge(async (charger, run) => {
  await run('attach');
  run7(charger, 1);
  run7(charger, 2);
  await run('poll');
  let { messages } = await run('cmd stop 2');
  assert.deepEqual(result(messages), { type: 'command', command: 'stop', channel: 2, ok: true });
  assert.equal(charger.input.get(0x200 + 4), 0);
  assert.equal(charger.input.get(0x100 + 4), 100, 'the other channel goes on');
  assert.deepEqual(orders(charger), [0]);
  assert.deepEqual(charger.writes, [[0x8002, 1], [0x8003, 0x55aa], [0x8004, 0], [0x8003, 0], [0x8002, 0]]);
  ({ messages } = await run('cmd stop 2'));
  assert.equal(result(messages).ok, true);
  assert.deepEqual(orders(charger), [0], 'a second stop would clear the results');
}));

test('the clear command makes a stopped or finished channel ready, and leaves a running one', { skip }, () => withBridge(async (charger, run) => {
  await run('attach');
  run7(charger, 1);
  await run('poll');
  let { messages } = await run('cmd clear 1');
  assert.equal(result(messages).ok, false);
  assert.equal(charger.writes.length, 0);
  charger.input.set(0x100 + 4, 0);
  for (const status of [1, 40]) {
    charger.input.set(0x100 + 55, status);
    await run('poll');
    ({ messages } = await run('cmd clear 1'));
    assert.equal(result(messages).ok, true, result(messages).message);
    assert.equal(charger.input.get(0x100 + 55), 0, String(status));
  }
}));

test('a stop is refused on firmware older than it was tried with', { skip }, () => withBridge(async (charger, run) => {
  charger.input.set(7, 1108);
  await run('attach');
  run7(charger, 1);
  const { messages } = await run('cmd stop 1');
  assert.equal(result(messages).ok, false);
  assert.equal(charger.writes.length, 0);
}));

test('a stop on newer firmware stops only the channel asked for', { skip }, () => withBridge(async (charger, run) => {
  charger.input.set(7, 1200);
  await run('attach');
  run7(charger, 1);
  run7(charger, 2);
  await run('poll');
  const { messages } = await run('cmd stop 2');
  assert.equal(result(messages).ok, true, result(messages).message);
  assert.equal(charger.input.get(0x200 + 4), 0);
  assert.equal(charger.input.get(0x100 + 4), 100);
}));

test('a stop is refused when the charger reports no firmware version', { skip }, () => withBridge(async (charger, run) => {
  charger.input.set(7, 0x8000);
  await run('attach');
  run7(charger, 1);
  assert.equal(result((await run('cmd stop 1')).messages).ok, false);
  assert.equal(charger.writes.length, 0);
}));

test('a command with a payload that is not right does nothing', { skip }, () => withBridge(async (charger, run) => {
  await run('attach');
  run7(charger, 1);
  for (const command of ['stop', 'stop 3', 'stop 0', 'stop 1x', 'interval 0', 'interval 61', 'interval', 'start 1']) {
    assert.equal(result((await run(`cmd ${command}`)).messages).ok, false, command);
  }
  assert.equal(charger.writes.length, 0);
}));

test('the other commands: the memories, the interval and a restart', { skip }, () => withBridge(async (charger, run) => {
  await run('attach');
  let { messages, ok } = await run('cmd read_memories');
  assert.equal(result(messages).ok, true);
  assert.ok(last(messages, 'memories'));
  assert.deepEqual(result((await run('cmd interval 5')).messages), { type: 'command', command: 'interval', seconds: 5, ok: true });
  ({ messages, ok } = await run('cmd restart'));
  assert.equal(result(messages).ok, true);
  assert.equal(ok, false, 'the program is told to restart');
  assert.equal(charger.writes.filter(([address]) => address !== 0x8001).length, 0);
}));

test('a capacity below zero is told as the web editor shows it, not as a huge number', { skip }, () => withBridge(async (charger, run) => {
  await run('attach');
  charger.input.set(0x100 + 55, 40);
  charger.input.set(0x100 + 7, 0xffc2);
  charger.input.set(0x100 + 8, 0xffff);
  const { messages } = await run('poll');
  assert.equal(json(messages, 'ch/1/live').capacity_mAh, -62);
  assert.equal(json(messages, 'ch/1/alert').capacity_mAh, -62);
  const events = messages.filter((m) => m.topic === 'events').map((m) => JSON.parse(m.payload));
  assert.equal(events.find((e) => e.channel === 1).capacity_mAh, -62);
}));

test('the bridge knows when a channel is working, which holds back an update', { skip }, () => withBridge(async (charger, run) => {
  assert.equal((await run('running')).ok, false, 'no charger');
  await run('attach');
  await run('poll');
  assert.equal((await run('running')).ok, false);
  run7(charger, 2);
  await run('poll');
  assert.equal((await run('running')).ok, true);
  await run('detach');
  assert.equal((await run('running')).ok, false);
}));

type Run = Parameters<Parameters<typeof withBridge>[0]>[1];

/** The web editor's own USB code, talking through the bridge as it does over the network. */
function through(run: Run): UsbCharger {
  let replies: Uint8Array[] = [];
  return new UsbCharger({
    async send(report) {
      const { ok, answer } = await run(`relay ${Buffer.from(report).toString('hex')}`);
      if (ok) replies.push(Uint8Array.from(Buffer.from(answer, 'hex')));
    },
    receive: async () => replies.shift() ?? null,
    drain() { replies = []; },
  }, 100, 100);
}

test('the web editor reads, writes, starts and stops through the bridge', { skip }, () => withBridge(async (charger, run) => {
  await run('attach');
  const usb = through(run);
  assert.equal((await usb.info()).model, 'DX8');
  const s = await usb.pull();
  const next = Uint8Array.from(s.memories[1]!);
  next[0x0e] = next[0x0e]! ^ 1;
  await usb.writeMemory(1, s.memories[1]!, next);
  const setup = Uint8Array.from(s.system);
  setup[0x02] = setup[0x02]! + 1;
  await usb.writeSystem(s.system, setup, true);
  const moved = listWith(s.order, [...s.order.subarray(2, 2 + s.order[0]!)].reverse());
  await usb.writeOrder(s.order, moved);
  assert.ok(charger.writes.some(([address, value]) => address === 0x8004 && value === 5), 'a memory was saved');
  // A start with a balance lead or not, a change of its current, and a stop.
  await usb.startChannel({ channel: 2, slot: 2, program: 'charge', list: moved, memory: s.memories[2]!, limits: { chargeA: 0.5, dischargeA: 0, maxV: 4.4 } });
  assert.equal(charger.started.length, 1);
  assert.equal((await usb.stopChannel(2)).currentA, 0);
  assert.equal((await usb.clearChannel(2)).run, 0);
  // Only reads and the editor's own addresses get through.
  const refuse = async (bytes: number[]) => {
    const report = new Uint8Array(64);
    report.set(bytes);
    const before = charger.writes.length;
    const { ok, answer } = await run(`relay ${Buffer.from(report).toString('hex')}`);
    assert.equal(ok, false);
    assert.match(answer, /does not pass/);
    assert.equal(charger.writes.length, before);
  };
  await refuse([10, 0x30, 0x10, 0x80, 0x07, 0, 1, 2, 0, 1]); // an address the editor does not use
  await refuse([10, 0x30, 0x10, 0x80, 0x00, 0, 1, 2, 0, 3]); // a program it never starts
  await refuse([10, 0x30, 0x10, 0x80, 0x04, 0, 1, 2, 0, 6]); // an order it never gives
  await refuse([10, 0x30, 0x10, 0x80, 0x03, 0, 1, 2, 0, 1]); // not the unlock number
  await refuse([10, 0x30, 0x10, 0x8c, 0x60, 0, 1, 2, 0, 1]); // past the end of a memory
  await refuse([4, 0x30, 0x11, 0, 0, 0, 1]); // another function
}));

test('the bridge leaves the charger alone while the web editor writes, and locks orders when it leaves', { skip }, () => withBridge(async (charger, run) => {
  await run('attach');
  await run('poll');
  const report = new Uint8Array(64);
  report.set([10, 0x30, 0x10, 0x80, 0x03, 0, 1, 2, 0x55, 0xaa]);
  assert.equal((await run(`relay ${Buffer.from(report).toString('hex')}`)).ok, true);
  assert.deepEqual((await run('poll')).messages, []);
  const stop = json((await run('cmd stop 1')).messages, 'events');
  assert.equal(stop.ok, false);
  assert.match(stop.message, /website/);
  assert.equal((await run('memories')).ok, false);
  await run('relayend');
  assert.deepEqual(charger.writes.at(-1), [0x8003, 0]);
  await run('wait 6000');
  assert.equal((await run('memories')).ok, true);
}));

/** A write of one register, as the web editor frames it, in hex. */
const writeOf = (address: number, value: number) => Buffer.from(Uint8Array.of(10, 0x30, 0x10, address >> 8, address & 0xff, 0, 1, 2, value >> 8, value & 0xff, ...new Array<number>(54).fill(0))).toString('hex');

test('a lock that the charger did not acknowledge is sent again when the web editor leaves', { skip }, () => withBridge(async (charger, run) => {
  await run('attach');
  await run('poll');
  await run(`relay ${writeOf(0x8003, 0x55aa)}`);
  assert.equal((await run('running')).ok, true, 'an update waits while the charger is left to the web editor');
  charger.silent = true;
  assert.equal((await run(`relay ${writeOf(0x8003, 0)}`)).ok, false);
  charger.silent = false;
  const sent = charger.writes.length;
  await run('relayend');
  assert.deepEqual(charger.writes.slice(sent), [[0x8003, 0]]);
  await run('wait 6000');
  await run('poll');
  assert.equal((await run('running')).ok, false);
}));

/** The same charger, set up the same way, captured by the web page's code and by the bridge's. */
async function bothCaptures(prepare: (charger: FakeCharger) => void) {
  const fake = new FakeCharger();
  prepare(fake);
  const web = await captureCharger(new UsbCharger(fake, 20), 'test', '2026-01-01T00:00:00.000Z');
  let bridge: Capture | null = null;
  let writes: [number, number][] = [];
  await withBridge(async (charger, run) => {
    prepare(charger);
    await run('attach');
    bridge = JSON.parse((await run('capture')).answer) as Capture;
    writes = charger.writes;
  });
  return { web, bridge: bridge!, writes, webWrites: fake.writes };
}

const unknownModel = (charger: FakeCharger) => {
  charger.input.set(0, 64);
  for (let i = 1; i <= 6; i++) charger.input.set(i, 0x5e5e); // the serial number
  for (const c of [0x100, 0x200]) charger.input.set(c + 55, 0);
};

test('the bridge captures a charger as the web page does', { skip }, async () => {
  const { web, bridge, writes, webWrites } = await bothCaptures(unknownModel);
  assert.deepEqual(bridge.problems, []);
  assert.deepEqual(bridge, web);
  assert.deepEqual(writes, webWrites);
  assert.ok(writes.every(([address]) => address === 0x8001));
});

test('the bridge captures without selecting a memory while a channel is in use', { skip }, async () => {
  const { web, bridge, writes } = await bothCaptures((charger) => { unknownModel(charger); charger.input.set(0x200 + 55, 7); });
  assert.deepEqual(bridge, web);
  assert.equal(writes.length, 0);
});

test('the bridge captures what a charger answers in part', { skip }, async () => {
  const { web, bridge } = await bothCaptures((charger) => {
    unknownModel(charger);
    charger.input.set(9, 0xb3); // an odd setup size
    charger.input.set(10, 0); // a memory size that is not believed
  });
  assert.equal(bridge.setup?.length, 0xb3 * 2);
  assert.equal(bridge.blocks?.[0]?.length, 0x100);
  assert.deepEqual(bridge, web);
});

test('the bridge selects nothing when the selected memory cannot be read', { skip }, async () => {
  const { web, bridge, writes } = await bothCaptures((charger) => {
    unknownModel(charger);
    const send = charger.send.bind(charger);
    charger.send = async (q) => {
      if (q[2] === 3 && q[3] === 0x80 && q[4] === 1) charger.replies.push(Uint8Array.of(4, 0x30, 0x83, 2));
      else await send(q);
    };
  });
  assert.equal(writes.length, 0);
  assert.equal(bridge.selected, null);
  assert.deepEqual(bridge, web);
});

test('a capture that does not fit keeps what it can and says what is left out', { skip }, () => withBridge(async (charger, run) => {
  unknownModel(charger);
  await run('attach');
  const whole = (await run('capture')).answer;
  const { ok, answer } = await run(`capture ${whole.length + 4000}`);
  const file = JSON.parse(answer) as Capture;
  assert.ok(ok);
  assert.ok(file.memories.length < (JSON.parse(whole) as Capture).memories.length);
  assert.match(file.problems.join(), /file is full/);
  assert.equal(charger.selected, 2);
}));

test('the warning that the selection was left changed is kept when the problems are full', { skip }, () => withBridge(async (charger, run) => {
  unknownModel(charger);
  charger.bak[0x0a00] = 40; // a list of 40 memories
  for (let i = 0; i < 40; i++) charger.bak[0x0a02 + i] = i;
  const send = charger.send.bind(charger);
  charger.send = async (q) => {
    const address = (q[3]! << 8) | q[4]!;
    if (q[2] === 3 && address === 0x8c00) charger.replies.push(Uint8Array.of(4, 0x30, 0x83, 2)); // no memory can be read
    else await send(q);
    if (q[2] === 0x10 && charger.writes.length === 30) charger.input.set(0x100 + 55, 7); // then a program starts
  };
  await run('attach');
  const file = JSON.parse((await run('capture')).answer) as Capture;
  assert.equal(file.problems.length, 24);
  assert.match(file.problems.at(-1)!, /Selecting the earlier memory again/);
}));

test('the bridge captures a charger with one channel and a shorter list as the web page does', { skip }, async () => {
  const { web, bridge, writes, webWrites } = await bothCaptures((charger) => {
    unknownModel(charger);
    const send = charger.send.bind(charger);
    charger.send = async (q) => {
      const address = (q[3]! << 8) | q[4]!;
      const none = (q[2] === 4 && address >= 0x200 && address < 0x300) || (q[2] === 3 && address >= 0x8800 && address < 0x8c00 && address + q[6]! > 0x8811);
      if (none) charger.replies.push(Uint8Array.of(4, 0x30, q[2]! | 0x80, 2));
      else await send(q);
    };
  });
  assert.equal(bridge.channels[1], null);
  assert.ok(bridge.memories.length > 0);
  assert.deepEqual(bridge, web);
  assert.deepEqual(writes, webWrites);
});

test('the bridge keeps a second channel that answered and is refused later', { skip }, async () => {
  for (const status of [0, 0x8000]) {
    const { web, bridge, writes } = await bothCaptures((charger) => {
      unknownModel(charger);
      charger.input.set(0x200 + 55, status);
      const send = charger.send.bind(charger);
      let reads = 0;
      charger.send = async (q) => {
        if (q[2] === 4 && q[3] === 2 && q[4] === 0 && ++reads > 1) charger.replies.push(Uint8Array.of(4, 0x30, 0x84, 2));
        else await send(q);
      };
    });
    assert.equal(writes.length, 0, `status ${status}`);
    assert.deepEqual(bridge, web);
  }
});
