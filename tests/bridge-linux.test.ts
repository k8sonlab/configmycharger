// The Linux service end to end: the program, a real MQTT server and the fake charger in place of USB.
// Needs gcc, the libmosquitto headers and mosquitto; skipped without them.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createConnection, createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FakeCharger } from './fake-charger.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const path = `${process.env.PATH}:/usr/sbin`; // where Debian puts the mosquitto server
const has = (command: string, ...args: string[]) => spawnSync(command, args, { env: { PATH: path } }).error === undefined;
const skip = !(has('gcc', '--version') && has('mosquitto', '-h') && has('mosquitto_sub', '--help') && has('mosquitto_pub', '--help') && existsSync('/usr/include/mosquitto.h'))
  && 'needs gcc, libmosquitto-dev, mosquitto and mosquitto-clients';

async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  server.close();
  return port;
}

test('the Linux bridge publishes what it reads, reads memories on request and says goodbye', { skip, timeout: 60_000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'i2m-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const binary = join(dir, 'bridge-my-charger');
  execFileSync('gcc', ['-std=gnu11', '-Wall', '-Wextra', '-Werror', '-I', 'esp32/main/core', '-I', 'bridge-linux/src',
    'esp32/main/core/charger.c', 'esp32/main/core/bridge.c', 'bridge-linux/src/main.c', 'bridge-linux/src/mqtt.c',
    'bridge-linux/test/usb.c', '-lmosquitto', '-lm', '-o', binary], { cwd: root });
  // The real USB code has no charger to open here, so it is only compiled.
  execFileSync('gcc', ['-std=gnu11', '-Wall', '-Wextra', '-Werror', '-I', 'esp32/main/core', '-I', 'bridge-linux/src',
    '-c', 'bridge-linux/src/hidraw.c', '-o', join(dir, 'hidraw.o')], { cwd: root });

  const charger = new FakeCharger();
  let stopAtSelect = false;
  const usb = createServer((socket) => {
    let pending = Buffer.alloc(0);
    socket.on('data', async (data) => {
      pending = Buffer.concat([pending, data]);
      while (pending.length >= 64) {
        const report = Uint8Array.from(pending.subarray(0, 64));
        pending = pending.subarray(64);
        // As `docker stop` while the memories are read: at the first selection of one.
        if (stopAtSelect && report[2] === 0x10 && report[3] === 0x80 && report[4] === 0x01) {
          stopAtSelect = false;
          service.kill('SIGTERM');
          await new Promise((r) => setTimeout(r, 100));
        }
        await charger.send(report);
        for (let reply; (reply = await charger.receive());) socket.write(reply);
      }
    });
    socket.on('error', () => {});
  }).listen(0, '127.0.0.1');
  await once(usb, 'listening');
  t.after(() => usb.close());

  const port = await freePort();
  const env = { PATH: path };
  // No configuration file: the server then listens on localhost only, and Ubuntu's AppArmor profile would not let it
  // read one from a temporary folder.
  const broker = spawn('mosquitto', ['-p', String(port)], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  let brokerLog = '';
  broker.stderr.on('data', (data: Buffer) => { brokerLog += data.toString(); });
  t.after(() => broker.kill());

  // Started before the server may be listening, so it has to keep trying.
  const service = spawn(binary, [], {
    env: { MQTT_URL: `mqtt://127.0.0.1:${port}`, MQTT_PREFIX: 'test', POLL_SECONDS: '1', COMMANDS: '1', FAKE_CHARGER_PORT: String((usb.address() as AddressInfo).port) },
    stdio: 'ignore',
  });
  t.after(() => service.kill('SIGKILL'));

  // mosquitto_sub gives up when it is refused, so wait until the server takes connections.
  for (let up = false, end = Date.now() + 15_000; !up; await new Promise((r) => setTimeout(r, 50))) {
    assert.ok(Date.now() < end, `the server did not come up: ${brokerLog.slice(-600)}`);
    const probe = createConnection(port, '127.0.0.1');
    up = await once(probe, 'connect').then(() => true, () => false);
    probe.destroy();
  }

  const last = new Map<string, string>();
  const seen: string[] = [];
  const subscriber = spawn('mosquitto_sub', ['-h', '127.0.0.1', '-p', String(port), '-t', 'test/#', '-v'], { env, stdio: ['ignore', 'pipe', 'ignore'] });
  t.after(() => subscriber.kill());
  let pending = '';
  subscriber.stdout.on('data', (data: Buffer) => {
    const lines = (pending + data.toString()).split('\n');
    pending = lines.pop()!;
    for (const line of lines) {
      const space = line.indexOf(' ');
      const topic = line.slice(5, space); // without 'test/'
      last.set(topic, line.slice(space + 1));
      seen.push(topic);
    }
  });
  const until = async (what: () => boolean) => {
    for (const end = Date.now() + 15_000; !what(); await new Promise((r) => setTimeout(r, 50))) {
      assert.ok(Date.now() < end, `not seen in time: ${[...last].join(' | ').slice(0, 600)}\nserver: ${brokerLog.slice(-600)}`);
    }
  };

  await until(() => last.get('status') === 'online' && last.has('ch/1/live'));
  assert.equal(JSON.parse(last.get('charger')!).model, 'DX8');
  assert.equal(last.get('ch/1/state'), 'ready');
  const live = JSON.parse(last.get('ch/1/live')!);
  assert.equal(live.input_V, 11.292);
  assert.ok(Math.abs(live.time - Date.now()) < 60_000);

  assert.ok(!last.has('memories'), 'memories are only read on request');
  service.kill('SIGUSR1');
  await until(() => last.has('memories'));
  assert.ok(JSON.parse(last.get('memories')!).length > 0);

  const publish = (args: string[]) => execFileSync('mosquitto_pub', ['-h', '127.0.0.1', '-p', String(port), ...args], { env });
  const answered = () => JSON.parse(last.get('events') ?? '{}');
  charger.input.set(0x100 + 55, 7);
  charger.input.set(0x100 + 4, 100);
  publish(['-t', 'test/cmd/stop', '-m', '1', '-q', '1']);
  await until(() => answered().command === 'stop');
  assert.equal(answered().ok, true, answered().message);
  assert.equal(charger.input.get(0x100 + 4), 0);
  charger.input.set(0x100 + 55, 0);

  const selected = charger.selected;
  seen.length = 0;
  stopAtSelect = true;
  service.kill('SIGUSR1');
  const [code] = await once(service, 'exit');
  assert.equal(code, 0);
  await until(() => last.get('status') === 'offline' && last.get('ch/1/state') === 'offline');
  assert.equal(charger.selected, selected, 'the memory that was selected is selected again');
  assert.ok(!seen.includes('memories'), 'the read ended early');
});
