// The settings tables of web/manual.html, made from the field tables when the site is built,
// so that the manual lists what the editor knows and nothing else.

import { BATTERY_TYPES, FIELDS, TABS, VOLTAGES, fieldFor, appliesTo, formatValue, type FieldDef } from '../src/core/fields.ts';
import { DX8_SYSTEM, formatSystem, type SystemField } from '../src/core/system.ts';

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

export const settingsReference = (): string => `<section id="voltages">
<h2>Voltages per cell</h2>
<p>The range the editor accepts for each battery type.</p>
${voltages()}
</section>
<section id="memory">
<h2>Memory settings</h2>
<p>Grouped like the tabs of a memory. Ranges are for the DX8; other models have their own current and power limits.</p>
${memorySettings()}
</section>
<section id="setup">
<h2>Charger setup (DX8)</h2>
<p>Settings for the whole charger.</p>
${chargerSetup()}
</section>`;
