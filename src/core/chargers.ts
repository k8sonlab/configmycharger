// One profile per charger, as data: supporting another model, or a firmware that differs, should be a new
// entry here and not new code. Browser-safe, no Node-only APIs.

import { DUO_SYSTEM, DX12_SYSTEM, DX6_SYSTEM, DX8_SYSTEM, S6_SYSTEM, type SystemField } from './system.ts';
import { BATTERY_TYPES, CYCLE_MODES, FIELD_BY_KEY, type BatteryType, type ChargerFields, type FieldOption } from './fields.ts';

/** A setting the charger has whose place in a backup is not known: the editor shows it greyed out, with no value. */
export interface Gap {
  where: string; // the memory's tab, or the charger setup screen
  label: string;
  types?: readonly BatteryType[]; // every type where absent
}

export interface Charger {
  id: string; // as written in exports
  name: string; // as shown to people
  // How a backup is recognised. `versions`: the firmware versions (1109 = 1.19) of the files it was worked out from,
  // as written at 0x0002. Those and newer ones may be edited. Where absent, no version is known to be in the file.
  match: { model?: string; header?: readonly number[]; versions?: readonly number[] };
  types: readonly BatteryType[]; // battery type byte -> type
  viewOnly: boolean; // recognised, but nothing is written
  retype?: readonly BatteryType[]; // types a memory can be changed between; absent where that is not supported
  untried?: boolean; // editable, but no edited file has been restored on this charger yet: say so
  fileSize?: number; // bytes in a backup, where it is not the DX8's
  maxMemories?: number; // built-in ones included, where the charger holds fewer than the DX8
  syncCurrentA?: number; // most charge and discharge current of a memory that uses both channels together
  system?: readonly SystemField[]; // charger-wide settings; absent where their place is not known
  gaps?: readonly Gap[]; // memory settings not worked out
  setupGaps?: readonly Gap[]; // charger setup settings not worked out
  // Over USB: the device ID in register 0, and the firmware (1109 = 1.19) that writing was tried with on a real
  // charger. Writing, stopping and reading during a run also work with newer firmware (supportedVersion); an older
  // one is view only. Starting is for the listed ones only. Absent until a real one was read.
  // `stop` and `start` are the same for stopping and starting a channel. `startBy` says what the number of a memory
  // means in a start: its slot or its place in the list. While that is not known, only a memory where both are the same is started.
  // `startUntried`: stop and start are switched on, but were not tried on this model: say so before a start.
<<<<<<< HEAD
  // `stopTried`: of those, stop and clearing the results have been since.
=======
>>>>>>> origin/main
  // `readRunning`: the firmware that memories are read with while a channel runs. Tried on the DX8; the others took it over from there.
  // `channels` and `cells`: for a model with one channel, and for one that reports something else than 0x8000 in the
  // cell registers beyond its last cell. `systemBytes`: where the setup block is not the DX8's size.
  usb?: { id: number; write: readonly number[]; stop: readonly number[]; start: readonly number[]; startBy?: 'slot' | 'position'; readRunning?: readonly number[]; channels?: 1; cells?: number; systemBytes?: number; startUntried?: boolean; stopTried?: boolean } | undefined;
  fields: ChargerFields; // limits and choices that differ from the table in fields.ts
}

// The Pb menu's Normal or Reflex has not been found in any model's backup.
const PB_MODE: Gap = { where: 'Charge', label: 'Charge mode (Normal or Reflex)', types: ['Pb'] };

export const DX8: Charger = {
  id: 'DX8', name: 'DX8',
  // The first 6 header bytes (one DX8, firmware 1.19; 0x02 reads as the version, as on the Duos). The bytes
  // after them changed after a configuration was loaded on the charger, so they are not compared.
  match: { header: [0xe6, 0x75, 0x55, 0x04, 0xe8, 0x03], versions: [1109] },
  types: BATTERY_TYPES,
  viewOnly: false,
  system: DX8_SYSTEM,
  gaps: [PB_MODE],
  // Not Power: its memories hold settings this tool does not know.
  retype: BATTERY_TYPES.filter((t) => t !== 'Power'),
  usb: { id: 0xa6, write: [1109], stop: [1109], start: [1109], startBy: 'slot', readRunning: [1109] },
  fields: {}, // fields.ts is written from the DX8 manual
};

/** Auto, then 1S up to the most cells the model takes. */
function cells(most: number): { max: number; options: FieldOption[] } {
  return { max: most, options: Array.from({ length: most + 1 }, (_, n) => ({ value: n, label: n ? `${n}S` : 'Auto' })) };
}

// The DX12 writes its backups as the DX8 does: in one backup (firmware 1.19) the built-in memories are byte for
// byte the DX8's defaults. Limits from the DX12 manual V1.0.3 where they differ from the DX8 table. Currents
// go to 30 A, and to the manual's 50 A in synchronous channel mode only.
const DX12_PB_CELLS: FieldOption[] = [
  FIELD_BY_KEY.get('cells')!.typeRules!.Pb!.options![0]!,
  ...Array.from({ length: 20 }, (_, n) => ({ value: n + 1, label: `${2 * (n + 1)} V (${n + 1}S)`, alias: `${n + 1}S` })),
];
export const DX12: Charger = {
  ...DX8,
  id: 'DX12', name: 'DX12',
  match: { header: [0x0e, 0x76, 0x55, 0x04, 0xe8, 0x03], versions: [1109] },
  system: DX12_SYSTEM,
  syncCurrentA: 50,
  usb: { id: 0xa7, write: [1109], stop: [1109], start: [1109], startBy: 'slot', readRunning: [1109] },
  fields: {
    cells: { ...cells(12), types: { Pb: { min: 0, max: 20, options: DX12_PB_CELLS } } },
    full_charge_mV: { types: { LiHV: { max: 4450 } } },
    discharge_cutoff_mV: { types: { NiMH: { max: 50000 }, NiCd: { max: 50000 } } },
    // The owner's figure; the DX12 manual V1.0.3 says 36.5 V, as for the DX8.
    regen_voltage_limit_V: { max: 50 },
    power_voltage_mV: { max: 50000 },
    log_interval_s: { min: 0.2 },
  },
};

// No DX6 backup has been seen. The owner asked for the layout to be assumed from the DX8 and DX12, and the header
// is worked out from theirs: the first two bytes read 30182 on the DX8 and 30222 on the DX12, ten for each cell
// (the Duos step the same way), which makes the DX6 30162. A wrong guess leaves a DX6 file view only. Limits from
// the DX6 manual V1.0.2; where it says both 12S and 15S for Pb, the lower.
export const DX6: Charger = {
  ...DX8,
  id: 'DX6', name: 'DX6',
  match: { header: [0xd2, 0x75, 0x55, 0x04, 0xe8, 0x03], versions: [1109] },
  untried: true,
  system: DX6_SYSTEM,
  // No DX6 has been connected. Its device ID is a guess (the DX8 is 0xA6, the DX12 0xA7), so it is read only: a
  // wrong guess shows the real number on the page, to be reported.
  // Writing: the owner's call, before any DX6 was connected, for the firmware it was tried with on the DX8 and DX12.
  // Another firmware, ID or block size is not written to.
  usb: { id: 0xa5, write: [1109], stop: [1109], start: [1109], startUntried: true, readRunning: [1109] },
  fields: {
    cells: { ...cells(6), types: { Pb: { min: 0, max: 12, options: DX12_PB_CELLS.slice(0, 13) } } },
    charge_current_A: { max: 32 },
    discharge_current_A: { max: 32 },
    regen_current_limit_A: { max: 32 },
    regen_voltage_limit_V: { max: 28 },
    power_voltage_mV: { max: 28000 },
    power_current_A: { max: 32 },
  },
};

// The S6 has one channel and no USB PD. Worked out from one S6 backup: its records are the DX8's (the built-in
// memories hold the defaults of the S6 manual), while the file is shorter and starts otherwise. Limits from the
// S6 manual V1.0.4; it gives Pb as 1-12S in one place and 2-24 (volts, as the DX8 counts them) in another.
export const S6: Charger = {
  ...DX8,
  id: 'S6', name: 'S6',
  match: { header: [0xa2, 0x00, 0x01, 0x00, 0x01, 0x00] },
  fileSize: 0x3a00,
  maxMemories: 32, // 10 built-in + 22 custom
  system: S6_SYSTEM,
  // From captures (firmware 2103, no battery) of a charger with ID 162, the number an S6 backup starts with. Its
  // setup, list and memories matched that backup. It refused channel 2, and its cell registers past the 6th held 3904.
  // The owner read the memories of a real one with the editor. Writing was switched on, and the S6 listed as
  // supported, by the owner's call before writing or restoring was tried on it. Stop and start followed the same way,
  // as the DX8 does them. `startBy` is not known, so only a memory in the same slot as its place is started.
<<<<<<< HEAD
  usb: { id: 0xa2, write: [2103], stop: [2103], start: [2103], startUntried: true, stopTried: true, readRunning: [2103], channels: 1, cells: 6, systemBytes: 156 },
=======
  usb: { id: 0xa2, write: [2103], stop: [2103], start: [2103], startUntried: true, readRunning: [2103], channels: 1, cells: 6, systemBytes: 156 },
>>>>>>> origin/main
  gaps: [], // its Pb menu has not been checked
  setupGaps: ['Charge power limit', 'Discharge power limit', 'Anti-sparking of output port'].map((label) => ({ where: 'Output power', label })),
  fields: {
    cells: { ...cells(6), types: { Pb: { min: 0, max: 12, options: DX12_PB_CELLS.slice(0, 13) } } },
    charge_current_A: { max: 40 },
    discharge_current_A: { max: 40 },
    // With one channel there is no second one to run alongside, or to discharge into.
    channel_mode: { absent: true },
    regen_mode: { max: 1, options: [{ value: 0, label: 'Off' }, { value: 1, label: 'To input' }] },
    regen_channel_join: { absent: true }, regen_voltage_limit_V: { absent: true }, regen_current_limit_A: { absent: true },
    discharge_cutoff_mV: { types: { NiMH: { max: 25000 }, NiCd: { max: 25000 } } },
    power_voltage_mV: { min: 2000, max: 26500 },
    power_current_A: { min: 1, max: 40 },
  },
};

// Limits from the makers' manuals: 406DUO V1.2.0 and 4010DUO V2.8, the one in Junsi's download. Where a manual has less than a backup of the
// same model (LiHV, more cycle modes), the firmware is newer than the manual and the DX8 table stands.
const DUO_FIELDS: ChargerFields = {
  // Where the Duos keep "Show" and the two discharge switches has not been checked.
  extra_discharge: { absent: true }, discharge_balance: { absent: true },
  // Nor the memory options found on the DX8.
  channel_mode: { absent: true }, auto_save: { absent: true }, log_to_sd: { absent: true }, log_after_done: { absent: true },
  show_charge: { absent: true }, show_storage: { absent: true }, show_discharge: { absent: true },
  show_cycle: { absent: true }, show_balance: { absent: true },
  // Nor the NiMH and NiCd switch for charging from 0 V.
  allow_0V: { absent: true },
  // The other NiMH and NiCd charge options, and the NiZn, Pb, NiMH and NiCd voltages, are where the DX8 has them:
  // the factory values of three Duo backups match there, and changed NiMH memories differ there. Not tried on a Duo.
  charge_current_A: { max: 40 },
  discharge_current_A: { max: 40 },
  regen_voltage_limit_V: { min: 0.1, max: 40 },
  regen_current_limit_A: { max: 40 },
  // The Duo manuals give NiMH and NiCd the lithium cycle page, so all six modes, unlike the DX8. The two ending
  // in storage have not been seen in a NiMH or NiCd memory or tried on a Duo.
  cycle_mode: { types: { NiMH: { max: 5, options: CYCLE_MODES }, NiCd: { max: 5, options: CYCLE_MODES } } },
};

// The Duo models have no LTO and number the types differently. Worked out from the names of the built-in
// memories in one backup of each.
/** A Duo's gap, named and placed as fields.ts has it on the DX8. */
function gap(key: string, label?: string): Gap {
  const d = FIELD_BY_KEY.get(key)!;
  return { where: d.tab, label: label ?? d.label, ...(d.types && { types: d.types as readonly BatteryType[] }) };
}

// The settings DUO_FIELDS leaves absent, and the rest of the charger setup as the Duo manuals have it.
const DUO_GAPS: readonly Gap[] = [
  gap('show_charge', 'Programs shown on the charger'), gap('allow_0V'), PB_MODE,
  gap('extra_discharge'), gap('discharge_balance'),
  gap('channel_mode'), gap('auto_save'), gap('log_to_sd'), gap('log_after_done'),
];
const DUO_SETUP_GAPS: readonly Gap[] = Object.entries({
  'Temp. & fans': ['Temperature unit'],
  'Beep tone': ['Tones and their volume', 'Done beeps'],
  'LCD screen': ['Brightness', 'Contrast'],
  'Output power': ['Charge power limit', 'Discharge power limit', 'Channel partiality'],
  'Input limit, DC and battery': ['Low voltage limit', 'Current limit', 'Regen. voltage limit', 'Regen. current limit', 'Regen. capacity limit'],
}).flatMap(([where, labels]) => labels.map((label) => ({ where, label })));

const DUO = {
  gaps: DUO_GAPS,
  setupGaps: DUO_SETUP_GAPS,
  system: DUO_SYSTEM,
  types: ['LiPo', 'LiIo', 'LiFe', 'NiMH', 'NiCd', 'Pb', 'NiZn', 'LiHV'] as const,
  viewOnly: false,
  untried: true,
};

export const CHARGERS: readonly Charger[] = [
  DX8,
  DX12,
  DX6,
  S6,
  {
    id: '406DUO', name: '406 Duo', match: { model: '406DUO', versions: [2108, 2109] }, ...DUO, // 2.18 and 2.19
    fields: { ...DUO_FIELDS, cells: { ...cells(6), types: { Pb: { min: 0, ...cells(12) } } } },
  },
  {
    id: '4010DUO', name: '4010 Duo', match: { model: '4010DUO', versions: [2109] }, ...DUO, // 2.19
    fields: {
      ...DUO_FIELDS,
      // The manual's feature list says 10S for lithium, its setup page 8S.
      cells: { ...cells(10), types: { NiZn: cells(8), Pb: { min: 0, ...cells(15) } } },
      charge_current_A: { max: 40, types: { NiZn: { max: 30 } } },
      discharge_current_A: { max: 40, types: { NiZn: { max: 30 } } },
      // V2.8 takes a higher NiMH and NiCd pack voltage than the DX8's and the 406 Duo's 35 V.
      discharge_cutoff_mV: { types: { NiMH: { max: 40000 }, NiCd: { max: 40000 } } },
    },
  },
];

function textAt(bytes: Uint8Array, at: number, length: number): string {
  let s = '';
  for (let i = at; i < at + length && bytes[i] && bytes[i]! < 0x7f; i++) s += String.fromCharCode(bytes[i]!);
  return s;
}

const versionOf = (bytes: Uint8Array) => bytes[2]! | (bytes[3]! << 8);

/**
 * Junsi's newer firmware only fixes things (the owner's call), so a version that was tried, and any newer one, is
 * supported. 0x8000 is the charger's "no value" mark, not a version.
 */
export const supportedVersion = (tried: readonly number[], version: number) =>
  tried.length > 0 && version >= Math.min(...tried) && version < 0x8000;

/** Newer than every version that was tried: supported, but the person is told. */
export const newerVersion = (tried: readonly number[], version: number) =>
  supportedVersion(tried, version) && version > Math.max(...tried);

/** The firmware of a backup when it is newer than any the profile was worked out from, or null. */
export function newerFirmware(charger: Charger, bytes: Uint8Array): number | null {
  const { versions } = charger.match;
  return !charger.viewOnly && versions && newerVersion(versions, versionOf(bytes)) ? versionOf(bytes) : null;
}

/**
 * The profile naming the model in the file, or else the one whose header it carries. Anything else is read with
 * the DX8 layout.
 */
export function detectCharger(bytes: Uint8Array): Charger {
  const model = textAt(bytes, 0x0e0a, 16); // the Duo models write their name here
  const found = CHARGERS.find((c) => c.match.model === model);
  if (!found) return CHARGERS.find((c) => headerMatches(c, bytes)) ?? DX8;
  const { versions } = found.match;
  return versions && !supportedVersion(versions, versionOf(bytes)) ? { ...found, viewOnly: true } : found;
}

/**
 * False when the file does not carry the header this profile was verified with. Bytes 2 and 3 of a header with
 * `versions` are the firmware, which may also be newer.
 */
export function headerMatches(charger: Charger, bytes: Uint8Array): boolean {
  const { header, versions } = charger.match;
  if (!header || (versions && !supportedVersion(versions, versionOf(bytes)))) return false;
  return header.every((v, i) => (versions && (i === 2 || i === 3)) || bytes[i] === v);
}
