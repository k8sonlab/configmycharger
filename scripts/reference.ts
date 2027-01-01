// The settings tables of web/manual.html, made from the field tables when the site is built,
// so that the manual lists what the editor knows and nothing else.

import { BATTERY_TYPES, FIELDS, TABS, VOLTAGES, fieldFor, appliesTo, formatValue, type FieldDef } from '../src/core/fields.ts';
import { DX8, S6 } from '../src/core/chargers.ts';
import { DX8_SYSTEM, S6_SYSTEM, formatSystem, type SystemField } from '../src/core/system.ts';

const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const table = (head: string[], rows: string[][]) => `<div class="wide"><table>
<thead><tr>${head.map((h) => `<th scope="col">${esc(h)}</th>`).join('')}</tr></thead>
<tbody>${rows.map(([first, ...rest]) => `<tr><th scope="row">${esc(first!)}</th>${rest.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('\n')}</tbody>
</table></div>`;

function values(def: FieldDef): string {
  if (def.voltage) return 'Depends on the battery type, see above';
  if (def.options) return def.options.filter((o) => !o.unverified).map((o) => o.label).join(', ');
  const range = `${formatValue(def, def.min)} to ${formatValue(def, def.max)}`;
  return def.zeroMeans ? `${range}, or ${def.zeroMeans}` : range;
}

function voltages(): string {
  const cell = (use: keyof typeof VOLTAGES, type: (typeof BATTERY_TYPES)[number]) => {
    const r = VOLTAGES[use][type];
    return r ? `${r.min / 1000} to ${r.max / 1000} V${r.wholePack ? ' (whole pack)' : ''}, default ${r.def / 1000}` : '-';
  };
  const types = BATTERY_TYPES.filter((t) => t !== 'Power');
  return table(['Type', 'Charge to', 'Storage', 'Discharge to'], types.map((t) => [t, cell('charge', t), cell('storage', t), cell('discharge', t)]));
}

function memorySettings(): string {
  return TABS.map((tab) => {
    const rows = FIELDS.flatMap((f) => {
      const types = BATTERY_TYPES.filter((t) => appliesTo(f, t) && fieldFor(f, t).tab === tab);
      if (!types.length) return [];
      const groups = new Map<string, { label: string; value: string; types: string[] }>();
      for (const type of types) {
        const def = fieldFor(f, type);
        const label = def.section ? `${def.section}: ${def.label}` : def.label;
        const value = values(def);
        const key = JSON.stringify([label, value]);
        let group = groups.get(key);
        if (!group) {
          group = { label, value, types: [] };
          groups.set(key, group);
        }
        group.types.push(type);
      }
      return [...groups.values()].map((g) => [g.label, g.value, g.types.length === BATTERY_TYPES.length ? 'All' : g.types.join(', ')]);
    });
    return rows.length ? `<h3>${tab}</h3>\n${table(['Setting', 'Values', 'Battery types'], rows)}` : '';
  }).join('\n');
}

function systemValues(def: SystemField): string {
  if (def.options) return def.options.map((o) => o.label).join(', ');
  const range = `${formatSystem(def, def.min)} to ${formatSystem(def, def.max)}`;
  return def.zeroMeans ? `${range}, or ${def.zeroMeans}` : range;
}

function chargerSetup(): string {
  const sections = [...new Set(DX8_SYSTEM.map((f) => f.section))].filter((s) => !/source [234]$/.test(s));
  return sections.map((section) => `<h3>${esc(section.replace(/, source 1$/, ' (each of the four sources)'))}</h3>\n${
    table(['Setting', 'Values'], DX8_SYSTEM.filter((f) => f.section === section).map((f) => [f.label, systemValues(f)]))}`).join('\n');
}

// Where the S6 and the DX8 differ, from their profiles, so this follows what the editor does.
function s6Memory(): string {
  const groups = new Map<string, { row: string[]; types: string[] }>();
  for (const f of FIELDS) {
    for (const type of BATTERY_TYPES) {
      if (!appliesTo(f, type, DX8)) continue;
      const dx8 = fieldFor(f, type, DX8);
      const s6 = fieldFor(f, type, S6);
      // A long list of cell counts is shortened to its ends.
      const limits = (d: FieldDef) => (d.options && d.options.length > 12
        ? `${d.options[0]!.label}, or ${d.options[1]!.label} to ${d.options.at(-1)!.label}`
        : d.options ? values(d) : values({ ...d, voltage: undefined }));
      const own = appliesTo(f, type, S6) ? limits(s6) : 'Not offered';
      if (own === limits(dx8)) continue;
      const row = [dx8.section ? `${dx8.section}: ${dx8.label}` : dx8.label, limits(dx8), own];
      const key = JSON.stringify(row);
      const group = groups.get(key) ?? { row, types: [] };
      group.types.push(type);
      groups.set(key, group);
    }
  }
  return table(['Setting', 'DX8', 'S6', 'Battery types'], [...groups.values()].map((g) => [...g.row, g.types.length === BATTERY_TYPES.length ? 'All' : g.types.join(', ')]));
}

function s6Setup(): string {
  const sections = [...new Set(S6_SYSTEM.map((f) => f.section))];
  return sections.map((section) => `<h4>${esc(section)}</h4>\n${
    table(['Setting', 'Values', 'In the editor'], S6_SYSTEM.filter((f) => f.section === section).map((f) => [f.label, systemValues(f), f.writable ? 'Can be changed' : 'Shown only']))}`).join('\n');
}

const s6 = (): string => `<section id="s6">
<h2>iCharger S6</h2>
<p>The S6 is under testing here: its layout was worked out from one backup, no edited file has been restored on an S6 yet, and it cannot be connected over USB. Check every changed setting on the charger before you connect a battery.</p>
<h3>The charger</h3>
<p>From the <a href="https://www.mttec.de/download/Junsi/S6/S6_User_Manual_en.pdf">S6 user manual</a> (V1.0.4).</p>
${table(['What', 'S6'], [
  ['Channels', 'One'],
  ['Input', '9 to 32 V, under 45 A'],
  ['Charge', 'Up to 40 A and 1100 W'],
  ['Discharge', 'Up to 40 W, or 1100 W when it feeds the input'],
  ['Balance current', 'Up to 2 A'],
  ['Lithium and NiZn packs', '1 to 6 cells, balanced'],
  ['Pb', '1 to 12 cells'],
  ['NiMH, NiCd', '1 to 20 cells'],
  ['Power supply', 'Up to 26.5 V and 40 A'],
  ['Memories', '10 built-in and up to 22 of your own'],
])}
<h3>Memory settings that differ from the DX8</h3>
<p>Everything not listed here is as in <a href="#memory">Memory settings</a>. With one channel, the S6 cannot run both channels together or discharge into a second one.</p>
${s6Memory()}
<h3>Charger setup</h3>
<p>The settings of an S6 file that the editor knows. It does not know where the S6 keeps its output power limits or anti-sparking, and it knows one input limit. The S6 has no USB PD.</p>
${s6Setup()}
</section>`;

export const settingsReference = (): string => `<section id="voltages">
<h2>Voltages per cell</h2>
<p>The range the editor accepts for each battery type.</p>
${voltages()}
</section>
<section id="memory">
<h2>Memory settings</h2>
<p>Grouped like the tabs of a memory. Ranges are for the DX8; other models have their own current and power limits. See <a href="#s6">iCharger S6</a> for that one.</p>
${memorySettings()}
</section>
<section id="setup">
<h2>Charger setup (DX8)</h2>
<p>Settings for the whole charger. The S6 has its own list under <a href="#s6">iCharger S6</a>.</p>
${chargerSetup()}
</section>
${s6()}`;
