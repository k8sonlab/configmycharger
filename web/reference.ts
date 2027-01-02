// What the Manual tab of web/help.html shows for a chosen charger and battery type, made from the field tables and the charger
// profiles, so that the manual lists what the editor knows and nothing else.

import { FIELDS, TABS, VOLTAGES, appliesTo, fieldFor, formatValue, type BatteryType, type FieldDef } from '../src/core/fields.ts';
import type { Charger } from '../src/core/chargers.ts';
import { formatSystem, type SystemField } from '../src/core/system.ts';

const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const table = (head: string[], rows: string[][]) => `<div class="wide"><table>
<thead><tr>${head.map((h) => `<th scope="col">${esc(h)}</th>`).join('')}</tr></thead>
<tbody>${rows.map(([first, ...rest]) => `<tr><th scope="row">${esc(first!)}</th>${rest.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('\n')}</tbody>
</table></div>`;

// What is worth knowing about a charger before its limits.
const NOTES: Record<string, string> = {
  DX6: 'Two channels. No DX6 backup or charger has been seen, so its layout is assumed to be the DX8’s.',
  DX8: 'Two channels.',
  DX12: 'Two channels.',
  S6: 'One channel. Its layout was worked out from one backup. Reading its memories, Stop and Clear results over USB were tried on a real one; restoring an edited file, writing over USB and Start were not.',
  '406DUO': 'Under testing: no edited Duo file has been restored on a charger yet. Settings not yet worked out for the Duos are greyed out in the editor, not listed here.',
  '4010DUO': 'Under testing: no edited Duo file has been restored on a charger yet. Settings not yet worked out for the Duos are greyed out in the editor, not listed here.',
};

const S6_FACTS = [
  ['Input', '9 to 32 V, under 45 A'],
  ['Charge', 'Up to 40 A and 1100 W'],
  ['Discharge', 'Up to 40 W, or 1100 W when it feeds the input'],
  ['Balance current', 'Up to 2 A'],
  ['Lithium and NiZn packs', '1 to 6 cells, balanced'],
  ['Pb', '1 to 12 cells'],
  ['NiMH, NiCd', '1 to 20 cells'],
  ['Power supply', 'Up to 26.5 V and 40 A'],
  ['Memories', '10 built-in and up to 22 of your own'],
];

function values(def: FieldDef, charger: Charger, type: BatteryType): string {
  const voltage = def.voltage && VOLTAGES[def.voltage][type];
  if (def.options) {
    const options = def.options.filter((o) => !o.unverified);
    // A long list of cell counts is shortened to its ends.
    return options.length > 12 ? `${options[0]!.label}, or ${options[1]!.label} to ${options.at(-1)!.label}` : options.map((o) => o.label).join(', ');
  }
  let range = `${formatValue(def, def.min)} to ${formatValue(def, def.max)}`;
  if (def.zeroMeans) range += `, or ${def.zeroMeans}`;
  const sync = (def.key === 'charge_current_A' || def.key === 'discharge_current_A') && charger.syncCurrentA;
  if (sync) range += ` (${sync} A with both channels together)`;
  return voltage ? `${range}, default ${formatValue(def, voltage.def)}` : range;
}

function memorySettings(charger: Charger, type: BatteryType): string {
  return TABS.map((tab) => {
    const rows = FIELDS.flatMap((f) => {
      if (f.key === 'battery_type' || !appliesTo(f, type, charger)) return []; // the type is what was picked
      const def = fieldFor(f, type, charger);
      if (def.unmapped || def.tab !== tab) return [];
      return [[def.section ? `${def.section}: ${def.label}` : def.label, values(def, charger, type) + (def.writable ? '' : ' (shown only)')]];
    });
    return rows.length ? `<h3>${tab}</h3>\n${table(['Setting', 'Values'], rows)}` : '';
  }).join('\n');
}

function systemValues(def: SystemField): string {
  if (def.options) return def.options.map((o) => o.label).join(', ');
  const range = `${formatSystem(def, def.min)} to ${formatSystem(def, def.max)}`;
  return def.zeroMeans ? `${range}, or ${def.zeroMeans}` : range;
}

// The input sources all have the same limits, so the first stands for them.
function chargerSetup(charger: Charger): string {
  const system = charger.system?.filter((f) => !/source [234]$/.test(f.section));
  if (!system) return '<p>The editor does not change the charger setup of this model.</p>';
  return [...new Set(system.map((f) => f.section))].map((section) => `<h3>${esc(section.replace(/, source 1$/, ' (each of the four sources)'))}</h3>\n${
    table(['Setting', 'Values'], system.filter((f) => f.section === section).map((f) => [f.label, systemValues(f) + (f.writable ? '' : ' (shown only)')]))}`).join('\n');
}

/** A battery type's memory settings on one charger. */
export function reference(charger: Charger, type: BatteryType): string {
  return `<p>${esc(NOTES[charger.id] ?? '')}</p>
<h3 class="part">${esc(`${type} on the ${charger.name}`)}</h3>
${memorySettings(charger, type)}`;
}

/** What is set once for the whole charger, whatever the battery. */
export function setupReference(charger: Charger): string {
  const facts = charger.id === 'S6'
    ? `<h3>The charger</h3>
<p>From the <a href="https://www.mttec.de/download/Junsi/S6/S6_User_Manual_en.pdf">S6 user manual</a> (V1.0.4).</p>
${table(['What', 'S6'], S6_FACTS)}`
    : '';
  return `<p>${esc(NOTES[charger.id] ?? '')}</p>
${chargerSetup(charger)}
${facts}`;
}
