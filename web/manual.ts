// The two choices of the Manual page: a charger and a battery type.

import { CHARGERS } from '../src/core/chargers.ts';
import { reference } from './reference.ts';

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

charger.replaceChildren(...CHARGERS.map((c) => new Option(c.name, c.id)));
charger.value = 'DX8';
charger.addEventListener('change', types);
battery.addEventListener('change', show);
types();
