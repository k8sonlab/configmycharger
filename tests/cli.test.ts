import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RECORDS_OFFSET, batteryType, getDisplayName, getField, parseBak } from '../src/core/bak.ts';
import { FIELD_BY_KEY } from '../src/core/fields.ts';
import { syntheticBak, syntheticDuoBak, syntheticDx12Bak, syntheticSetupBak } from './helpers.ts';

const CLI = fileURLToPath(new URL('../src/cli.ts', import.meta.url));

test('the CLI changes no file with a header it does not know', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cli-'));
  try {
    const inp = join(dir, 'in.bak');
    const out = join(dir, 'out.bak');
    const run = (...args: string[]) => execFileSync(process.execPath, [CLI, ...args], { stdio: 'pipe' });
    for (const known of [syntheticBak(), syntheticDx12Bak()]) {
      const other = Uint8Array.from(known);
      other[2] = 0x54; // an older firmware
      writeFileSync(inp, other);
      for (const args of [['set', inp, out, '0', 'cells=2'], ['move', inp, out, '0', '0'], ['copy', inp, out, '0', 'x']]) {
        assert.throws(() => run(...args), /can be read but not changed/);
      }
      assert.equal(existsSync(out), false);
      run('show', inp);
      writeFileSync(inp, known);
      run('set', inp, out, '0', 'cells=2');
      rmSync(out);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the CLI prints no control bytes from a file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cli-'));
  try {
    const inp = join(dir, 'in.bak');
    const file = syntheticBak();
    file.set([0x1b, 0x5b, 0x32, 0x4a, 0x0a, 0x9b, 0], RECORDS_OFFSET + 2); // clear screen, a new line, an 8-bit CSI
    writeFileSync(inp, file);
    const out = execFileSync(process.execPath, [CLI, 'show', inp], { encoding: 'utf8', stdio: 'pipe' });
    assert.match(out, /\?\[2J\?\?/);
    assert.doesNotMatch(out, /[\x00-\x09\x0b-\x1f\x7f-\x9f]/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** Runs the CLI in a folder that holds `in.bak`. */
function inFolder(body: (run: (...args: string[]) => string, at: (name: string) => string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'cli-'));
  try {
    const at = (name: string) => join(dir, name);
    writeFileSync(at('in.bak'), syntheticSetupBak());
    body((...args) => execFileSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: 'utf8', stdio: 'pipe' }), at);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const bytes = (path: string) => new Uint8Array(readFileSync(path));
const value = (path: string, key: string) => getField(parseBak(bytes(path)), 1, FIELD_BY_KEY.get(key)!);

test('CLI: show lists every memory and leaves the file alone', () => inFolder((run, at) => {
  const out = run('show', 'in.bak');
  assert.match(out, /records: 3, display order: \[1, 0, 2\]/);
  assert.match(out, /#1 \[user\] +LiPo_test/);
  assert.match(out, /#0 \[built-in\] LiPo/);
  assert.deepEqual(bytes(at('in.bak')), syntheticSetupBak());
}));

test('CLI: an export that is imported unchanged gives the same bytes, and an edited one is applied', () => inFolder((run, at) => {
  for (const kind of ['json', 'csv']) {
    run('export', 'in.bak', `edits.${kind}`);
    assert.match(run('import', 'in.bak', `edits.${kind}`, `same-${kind}.bak`), /0 change\(s\)/);
    assert.deepEqual(bytes(at(`same-${kind}.bak`)), syntheticSetupBak());
  }
  const doc = JSON.parse(readFileSync(at('edits.json'), 'utf8'));
  doc.memories.find((m: { slot: number }) => m.slot === 1).settings.capacity_mAh = 1300;
  writeFileSync(at('edits.json'), JSON.stringify(doc));
  assert.match(run('import', 'in.bak', 'edits.json', 'new.bak'), /slot 1 capacity_mAh: 5600 -> 1300\n1 change/);
  assert.equal(value(at('new.bak'), 'capacity_mAh'), 1300);
}));

test('CLI: set changes settings, the name and the battery type', () => inFolder((run, at) => {
  run('set', 'in.bak', 'a.bak', '1', 'capacity_mAh=2200', 'name=Racer');
  assert.equal(value(at('a.bak'), 'capacity_mAh'), 2200);
  assert.equal(getDisplayName(parseBak(bytes(at('a.bak'))), 1).name, 'Racer');
  assert.match(run('set', 'in.bak', 'b.bak', '1', 'battery_type=life'), /LiPo -> LiFe/);
  assert.equal(batteryType(parseBak(bytes(at('b.bak'))), 1), 'LiFe');
}));

test('CLI: a refused value writes nothing', () => inFolder((run, at) => {
  for (const [pair, why] of [['capacity_mAh=9999999', /outside allowed range/], ['capacity_mAh=lots', /not understood/], ['nonsense=1', /Unknown field/], ['cells', /Expected key=value/], ['battery_type=Coal', /is not one of/]] as const) {
    assert.throws(() => run('set', 'in.bak', 'out.bak', '1', pair), why, pair);
  }
  assert.equal(existsSync(at('out.bak')), false);
}));

test('CLI: move and copy change the list of memories', () => inFolder((run, at) => {
  assert.match(run('move', 'in.bak', 'moved.bak', '2', '0'), /\[1, 0, 2\] -> \[2, 1, 0\]/);
  assert.deepEqual(parseBak(bytes(at('moved.bak'))).order, [2, 1, 0]);
  run('copy', 'in.bak', 'copied.bak', '1', 'Spare');
  assert.equal(parseBak(bytes(at('copied.bak'))).recordCount, 4);
}));

test('CLI: convert adds the person\'s own memories to a backup of another charger', () => inFolder((run, at) => {
  writeFileSync(at('duo.bak'), syntheticDuoBak());
  assert.match(run('convert', 'in.bak', 'duo.bak', 'out.bak'), /1 memories added/);
  assert.equal(parseBak(bytes(at('out.bak'))).recordCount, 4);
  assert.throws(() => run('convert', 'in.bak', 'duo.bak', 'other.bak', '9'), /No memory in slot 9/);
  assert.equal(existsSync(at('other.bak')), false);
}));

test('CLI: diff names what differs', () => inFolder((run) => {
  assert.match(run('diff', 'in.bak', 'in.bak'), /files are identical/);
  run('set', 'in.bak', 'a.bak', '1', 'capacity_mAh=2200');
  assert.match(run('diff', 'in.bak', 'a.bak'), /0x[0-9a-f]{4} {2}e0 -> 98 .*LiPo_test|2 byte\(s\) differ/);
}));

test('CLI: the input is never written over, and another file only with --force', () => inFolder((run, at) => {
  assert.throws(() => run('set', 'in.bak', 'in.bak', '1', 'capacity_mAh=2200'));
  assert.throws(() => run('set', 'in.bak', 'in.bak', '1', 'capacity_mAh=2200', '--force'));
  assert.deepEqual(bytes(at('in.bak')), syntheticSetupBak());
  writeFileSync(at('taken.bak'), 'mine');
  assert.throws(() => run('set', 'in.bak', 'taken.bak', '1', 'capacity_mAh=2200'));
  assert.equal(readFileSync(at('taken.bak'), 'utf8'), 'mine');
  run('set', 'in.bak', 'taken.bak', '1', 'capacity_mAh=2200', '--force');
  assert.equal(value(at('taken.bak'), 'capacity_mAh'), 2200);
}));

test('CLI: a call with missing arguments prints the usage', () => inFolder((run) => {
  for (const args of [[], ['show'], ['export', 'in.bak'], ['set', 'in.bak', 'o.bak'], ['nonsense']]) assert.throws(() => run(...args), /usage:/);
}));
