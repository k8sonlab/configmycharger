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

test('the manual gives the limits of each series', () => {
  const [, dx, s, duo] = settingsReference().split(/<section id="(?:dx|s|duo)">/);
  assert.match(dx!, /Charge current<\/th><td>0.05 A to 32.00 A<\/td><td>0.05 A to 30.00 A<\/td><td>0.05 A to 30.00 A \(50 A with both/);
  assert.match(dx!, /Channel mode<\/th><td class="all" colspan="3">Asynchronous, Synchronous<\/td>/);
  assert.match(dx!, /<th class="types" scope="colgroup" colspan="4">For Power<\/th><\/tr>\n<tr><th scope="row">Output voltage/);
  assert.match(s!, /Channel mode<\/th><td>Not offered/);
  assert.match(s!, /Regenerative mode<\/th><td>Off, To input<\/td>/);
  assert.match(duo!, /Charge current<\/th><td class="all" colspan="2">0.05 A to 40.00 A<\/td>/);
  assert.match(duo!, /Extra discharge<\/th><td class="all" colspan="2">Not in the editor/);
  assert.match(duo!, /Auto save before the program runs<\/th><td class="all" colspan="2">Not in the editor/);
});
