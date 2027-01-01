// The Manual page's lists: a charger and a battery type for memory settings, a charger alone for its setup.

import { CHARGERS } from '../src/core/chargers.ts';
import { reference, setupReference } from './reference.ts';

const charger = document.getElementById('charger') as HTMLSelectElement;
const battery = document.getElementById('battery') as HTMLSelectElement;
const out = document.getElementById('reference')!;

const chosen = () => CHARGERS.find((c) => c.id === charger.value)!;

function show(): void {
  const type = chosen().types.find((t) => t === battery.value)!;
  out.innerHTML = reference(chosen(), type); // our own tables, escaped
}

function types(): void {
  const before = battery.value;
  battery.replaceChildren(...chosen().types.map((t) => new Option(t, t)));
  if (chosen().types.some((t) => t === before)) battery.value = before;
  show();
}

const setup = document.getElementById('setup-charger') as HTMLSelectElement;
const setupOut = document.getElementById('setup-reference')!;
const showSetup = () => { setupOut.innerHTML = setupReference(CHARGERS.find((c) => c.id === setup.value)!); };

for (const select of [charger, setup]) {
  select.replaceChildren(...CHARGERS.map((c) => new Option(c.name, c.id)));
  select.value = 'DX8';
}
setup.addEventListener('change', showSetup);
showSetup();
charger.addEventListener('change', types);
battery.addEventListener('change', show);
types();
