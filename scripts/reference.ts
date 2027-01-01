// The settings tables of web/manual.html, made from the field tables when the site is built,
// so that the manual lists what the editor knows and nothing else.

import { BATTERY_TYPES, FIELDS, TABS, VOLTAGES, fieldFor, appliesTo, formatValue, type FieldDef } from '../src/core/fields.ts';
import { CHARGERS, DX12, DX6, DX8, S6, type Charger } from '../src/core/chargers.ts';
import { DX8_SYSTEM, S6_SYSTEM, formatSystem, type SystemField } from '../src/core/system.ts';

const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// A row of one cell is a heading for the rows under it. `models` is how many columns after the first hold one charger each: a value they all share is written once.
const table = (head: string[], rows: string[][], models = 0) => {
  const cells = ([, ...rest]: string[]) => {
    const td = rest.map((c) => `<td>${esc(c)}</td>`);
    if (models > 1 && rest.slice(0, models).every((c) => c === rest[0])) td.splice(0, models, `<td class="all" colspan="${models}">${esc(rest[0]!)}</td>`);
    return td.join('');
  };
  return `<div class="wide"><table>
<thead><tr>${head.map((h) => `<th scope="col">${esc(h)}</th>`).join('')}</tr></thead>
<tbody>${rows.map((row) => (row.length === 1
    ? `<tr><th class="types" scope="colgroup" colspan="${head.length}">${esc(row[0]!)}</th></tr>`
    : `<tr><th scope="row">${esc(row[0]!)}</th>${cells(row)}</tr>`)).join('\n')}</tbody>
</table></div>`;
};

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

// The limits that differ between chargers, from their profiles, so this follows what the editor does.
const DUOS = CHARGERS.filter((c) => c.id.endsWith('DUO'));
const UNKNOWN = 'Not in the editor';

function memoryLimit(f: FieldDef, type: (typeof BATTERY_TYPES)[number], charger: Charger): string {
  if (!charger.types.includes(type)) return 'No such type';
  // The Duo profiles leave out what has not been worked out; on the others, left out means the charger lacks it.
  if (!appliesTo(f, type, charger)) return DUOS.includes(charger) ? UNKNOWN : 'Not offered';
  const d = fieldFor(f, type, charger);
  if (d.unmapped) return UNKNOWN;
  if (d.options) {
    // A long list of cell counts is shortened to its ends.
    return d.options.length > 12 ? `${d.options[0]!.label}, or ${d.options[1]!.label} to ${d.options.at(-1)!.label}` : values(d);
  }
  const range = values({ ...d, voltage: undefined });
  const sync = (f.key === 'charge_current_A' || f.key === 'discharge_current_A') && charger.syncCurrentA;
  return sync ? `${range} (${sync} A with both channels together)` : range;
}

function memoryLimits(shown: readonly Charger[]): string {
  const groups = new Map<string, { row: string[]; types: string[] }>();
  for (const f of FIELDS) {
    for (const type of BATTERY_TYPES) {
      if (!appliesTo(f, type, DX8)) continue;
      const known = CHARGERS.map((c) => memoryLimit(f, type, c)).filter((v) => v !== UNKNOWN && v !== 'No such type');
      const cells = shown.map((c) => memoryLimit(f, type, c));
      if (cells.every((v) => v === 'No such type')) continue;
      // What is not worked out for a charger shown here is listed even where the others agree.
      if (new Set(known).size < 2 && !cells.includes(UNKNOWN)) continue;
      const own = fieldFor(f, type, DX8);
      const row = [own.section ? `${own.section}: ${own.label}` : own.label, ...cells];
      const key = JSON.stringify(row);
      const group = groups.get(key) ?? { row, types: [] };
      group.types.push(type);
      groups.set(key, group);
    }
  }
  // The rows are gathered under the battery types they hold for, the widest group first.
  const byTypes = new Map<string, { types: string[]; rows: string[][] }>();
  for (const { row, types } of groups.values()) {
    const key = types.join(', ');
    const section = byTypes.get(key) ?? { types, rows: [] };
    section.rows.push(row);
    byTypes.set(key, section);
  }
  const sections = [...byTypes.values()].sort((a, b) => b.types.length - a.types.length);
  const head = ['Setting', ...shown.map((c) => c.name)];
  return table(head, sections.flatMap((g) => [[g.types.length === BATTERY_TYPES.length ? 'For all battery types' : `For ${g.types.join(', ')}`], ...g.rows]), shown.length);
}

// The input sources all have the same limits, so the first stands for them.
function setupLimits(shown: readonly Charger[]): string {
  const range = (c: Charger, key: string) => {
    const def = c.system?.find((d) => d.key === key);
    return def ? systemValues(def) : UNKNOWN;
  };
  const rows = DX8_SYSTEM.filter((d) => !/^input[234]_/.test(d.key))
    .filter((d) => new Set([DX6, DX8, DX12, S6].map((c) => range(c, d.key)).filter((v) => v !== UNKNOWN)).size > 1)
    .map((d) => [d.section.startsWith('Input limit') ? `Input: ${d.label}` : d.label, ...shown.map((c) => range(c, d.key))]);
  return table(['Charger setup', ...shown.map((c) => c.name)], rows, shown.length);
}

const dxSeries = (): string => `<section id="dx">
<h2>DX series</h2>
<p>The DX6, DX8 and DX12 have two channels each. The DX6 is under testing here: no DX6 backup has been seen, so its layout is assumed to be the DX8&rsquo;s.</p>
<h3>Memory limits</h3>
<p>The limits that are not the same on every charger. The others are in <a href="#memory">Memory settings</a>.</p>
${memoryLimits([DX6, DX8, DX12])}
<h3>Charger setup limits</h3>
${setupLimits([DX6, DX8, DX12])}
</section>`;

function s6Setup(): string {
  const sections = [...new Set(S6_SYSTEM.map((f) => f.section))];
  return sections.map((section) => `<h4>${esc(section)}</h4>\n${
    table(['Setting', 'Values', 'In the editor'], S6_SYSTEM.filter((f) => f.section === section).map((f) => [f.label, systemValues(f), f.writable ? 'Can be changed' : 'Shown only']))}`).join('\n');
}

const sSeries = (): string => `<section id="s">
<h2>S series</h2>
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
<h3>Memory limits</h3>
<p>The limits that are not the same on every charger. With one channel, the S6 cannot run both channels together or discharge into a second one.</p>
${memoryLimits([S6])}
<h3>Charger setup limits</h3>
${setupLimits([S6])}
<h3>Charger setup</h3>
<p>The settings of an S6 file that the editor knows. It does not know where the S6 keeps its output power limits or anti-sparking, and it knows one input limit. The S6 has no USB PD.</p>
${s6Setup()}
</section>`;

const duoSeries = (): string => `<section id="duo">
<h2>406 Duo and 4010 Duo</h2>
<p>Under testing here: no edited Duo file has been restored on a charger yet. The Duos have no LTO type, and the editor has no Power type for them. These are the settings that differ from one charger to another or are not known for the Duos. &ldquo;${UNKNOWN}&rdquo; means the setting has not been worked out for the Duos, not that the charger lacks it.</p>
${memoryLimits(DUOS)}
</section>`;

export const settingsReference = (): string => `<section id="voltages">
<h2>Voltages per cell</h2>
<p>The range the editor accepts for each battery type.</p>
${voltages()}
</section>
<section id="memory">
<h2>Memory settings</h2>
<p>Grouped like the tabs of a memory. Ranges are for the DX8; the other models&rsquo; limits are under <a href="#dx">DX series</a>, <a href="#s">S series</a> and <a href="#duo">406 Duo and 4010 Duo</a>.</p>
${memorySettings()}
</section>
<section id="setup">
<h2>Charger setup (DX series)</h2>
<p>Settings for the whole charger. These are the DX8&rsquo;s ranges: see <a href="#dx">DX series</a> for the DX6 and DX12, and <a href="#s">S series</a> for the S6.</p>
${chargerSetup()}
</section>
${dxSeries()}
${sSeries()}
${duoSeries()}`;
