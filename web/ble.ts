// The charger on an ESP32 bridge over Bluetooth Low Energy: the same reports as over USB, passed on by the bridge
// (esp32/main/ble.c). It needs no network. The password and the reports go to the bridge the person picks, over a link
// that was paired with its PIN, and nowhere else.
//
// Web Bluetooth: Chrome and Edge on Android, Windows, macOS and ChromeOS. Not on an iPhone or iPad. The Android app
// (android/) gives its web view the same through web/app.ts.

import { REPORT_SIZE } from '../src/core/usb.ts';
import type { OpenLink } from './hid.ts';
import { appBluetooth, native } from './app.ts';

export const SERVICE = '6b1c0001-6f0a-4b5e-9a3d-1c2e7f8a9b10';
export const SIGN_IN = '6b1c0002-6f0a-4b5e-9a3d-1c2e7f8a9b10';
export const REPORT = '6b1c0003-6f0a-4b5e-9a3d-1c2e7f8a9b10';
const SIGN_IN_MS = 90_000; // the person first types the PIN
const RETRY_MS = 5000; // long enough not to talk over the question for the PIN

// Web Bluetooth is not in TypeScript's own DOM types. Only what is used here.
interface Characteristic extends EventTarget {
  value?: DataView;
  startNotifications(): Promise<unknown>;
  writeValueWithResponse(value: Uint8Array): Promise<void>;
}
interface Service { getCharacteristic(uuid: string): Promise<Characteristic> }
interface Device extends EventTarget {
  gatt: { connected: boolean; connect(): Promise<{ getPrimaryService(uuid: string): Promise<Service> }>; disconnect(): void };
}
interface Bluetooth { requestDevice(options: { filters: { services: string[] }[] }): Promise<Device> }
const bluetooth: Bluetooth | undefined = native ? appBluetooth(native) : (navigator as unknown as { bluetooth?: Bluetooth }).bluetooth;

export const bluetoothSupported = bluetooth !== undefined;

const bytesOf = (c: Characteristic) => new Uint8Array(c.value!.buffer, c.value!.byteOffset, c.value!.byteLength).slice();

/** Lets the person pick a bridge and signs in. Null when they pick none. `gone` runs when the connection ends afterwards. */
export async function openBluetooth(password: string, gone: (why?: string) => void, log: (line: string) => void = () => {}): Promise<OpenLink | null> {
  if (!bluetooth) throw new Error('This browser cannot use Bluetooth');
  let device: Device;
  log('Bluetooth: choosing a bridge');
  try {
    device = await bluetooth.requestDevice({ filters: [{ services: [SERVICE] }] });
  } catch (e) {
    log(`Bluetooth: ${(e as Error).name}: ${(e as Error).message}`);
    // Closing the list is one reason for this error; no adapter, or Bluetooth switched off, is another.
    if ((e as Error).name === 'NotFoundError' && /cancel/i.test((e as Error).message)) return null;
    throw e;
  }
  log(`Bluetooth: connecting to ${(device as { name?: string }).name ?? 'the bridge'}`);

  let sequence = 0; // of the request under way, so that a late answer to an earlier one is not taken for it
  let reports: (Uint8Array | null)[] = []; // null: the bridge has no answer
  let wake: (() => void) | null = null;
  let said = ''; // why the bridge ends the connection
  let signedIn: (() => void) | null = null;
  let open = false;
  let closed = false; // by the page itself

  const lost = () => {
    log(`Bluetooth: the link ended${said ? `. ${said}` : ''}`);
    device.removeEventListener('gattserverdisconnected', lost);
    wake?.();
    signedIn?.();
    if (open && !closed) gone(said);
    open = false;
  };

  // Named, so that a second try does not add them twice.
  const onSignIn = (e: Event) => {
    const text = new TextDecoder().decode(bytesOf(e.target as unknown as Characteristic));
    if (text === 'ok') open = true;
    else said = text;
    signedIn?.();
  };
  const onReport = (e: Event) => {
    const bytes = bytesOf(e.target as unknown as Characteristic);
    if (bytes.length < 2 || (bytes[0]! | (bytes[1]! << 8)) !== sequence) return;
    reports.push(bytes.length === 2 + REPORT_SIZE ? bytes.slice(2) : null);
    wake?.();
  };

  const connect = async (): Promise<Characteristic> => {
    const service = await (await device.gatt.connect()).getPrimaryService(SERVICE);
    const signIn = await service.getCharacteristic(SIGN_IN);
    const report = await service.getCharacteristic(REPORT);
    signIn.addEventListener('characteristicvaluechanged', onSignIn);
    report.addEventListener('characteristicvaluechanged', onReport);
    await signIn.startNotifications();
    await report.startNotifications();
    // The first write brings up the question for the PIN, and fails on some systems until it is answered. Some send it
    // before the link is encrypted, so it holds nothing: the bridge takes it only once paired, and ignores it.
    await report.writeValueWithResponse(new Uint8Array(1));
    log('Bluetooth: paired, signing in');
    await signIn.writeValueWithResponse(new TextEncoder().encode(`admin:${password}`));
    return report;
  };

  const until = Date.now() + SIGN_IN_MS;
  let report: Characteristic;
  device.addEventListener('gattserverdisconnected', lost);
  try {
    for (;;) {
      const answered = new Promise<void>((done) => { signedIn = done; });
      try {
        report = await connect();
        const timer = setTimeout(() => signedIn?.(), Math.max(0, until - Date.now()));
        if (!open && !said) await answered;
        clearTimeout(timer);
        break;
      } catch (e) {
        log(`Bluetooth: ${(e as Error).message}`);
        // A link the bridge has ended, as after a wrong PIN, is not opened again: each try would count.
        if (said || !device.gatt.connected || Date.now() + RETRY_MS >= until) throw e;
        await new Promise((done) => setTimeout(done, RETRY_MS));
      }
    }
    if (!open) throw new Error('No answer');
    log('Bluetooth: signed in');
  } catch (e) {
    closed = true;
    device.gatt.disconnect();
    throw new Error(said || 'Could not sign in over Bluetooth. Check the PIN and the password, that Bluetooth is switched on in the bridge\u2019s setup page, and that you are close to it. If the PIN changed, remove the bridge from your device\u2019s Bluetooth settings first (' + (e as Error).message + ')');
  }
  signedIn = null;

  return {
    async send(data) {
      if (!open) throw new Error('The connection to the bridge ended');
      sequence = (sequence + 1) & 0xffff;
      const message = new Uint8Array(2 + data.length);
      message.set([sequence & 0xff, sequence >> 8]);
      message.set(data, 2);
      await report.writeValueWithResponse(message);
    },
    async receive(timeoutMs) {
      if (!reports.length && open) {
        await new Promise<void>((done) => {
          const timer = setTimeout(done, timeoutMs);
          wake = () => { clearTimeout(timer); done(); };
        });
        wake = null;
      }
      return reports.shift() ?? null;
    },
    drain() { reports = []; },
    async close() {
      closed = true;
      open = false;
      device.removeEventListener('gattserverdisconnected', lost);
      device.gatt.disconnect();
    },
  };
}
