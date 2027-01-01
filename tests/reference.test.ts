import { test } from 'node:test';
import assert from 'node:assert/strict';
import { settingsReference } from '../scripts/reference.ts';
import { FIELDS } from '../src/core/fields.ts';
import { DX8_SYSTEM } from '../src/core/system.ts';

const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

test('the manual lists every memory setting and charger setting', () => {
  const html = settingsReference();
  for (const f of [...FIELDS, ...DX8_SYSTEM.filter((d) => !/source [234]$/.test(d.section))]) assert.ok(html.includes(esc(f.label)), f.key);
  assert.doesNotMatch(html, /undefined|NaN|\[object/);
});

test('the manual says where the S6 differs', () => {
  const s6 = settingsReference().split('<section id="s6">')[1]!;
  assert.match(s6, /Channel mode<\/th><td>Asynchronous, Synchronous<\/td><td>Not offered/);
  assert.match(s6, /Regenerative mode<\/th><td>Off, To input, To channel<\/td><td>Off, To input<\/td>/);
});
