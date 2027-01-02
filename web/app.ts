// The site inside the Android app (android/). Its web view has no Web Bluetooth and no notifications, and saves no
// downloads, so the app does those and the page asks it to. In a browser `native` is undefined and nothing here runs.

/** What the app offers the page (android/app/src/main/java/app/configmycharger/Bridge.java). */
export interface Native {
  /** A Bluetooth step as JSON: {id, op, service?, uuid?, data?}. The answer comes back through `chargerApp`. */
  ble(message: string): void;
  /** True while there is something to watch: the app then keeps running with the screen off. */
  watch(on: boolean): void;
  /** False while Android shows no notifications of the app. */
  notifies(): boolean;
  alert(kind: string, title: string, body: string, tag: string): void;
  /** Saves to Downloads. False if that failed; the app says why. */
  save(name: string, type: string, base64: string): boolean;
}

export const native = (globalThis as unknown as { ChargerNative?: Native }).ChargerNative;

export const toBase64 = (bytes: Uint8Array) => { let text = ''; for (const b of bytes) text += String.fromCharCode(b); return btoa(text); };
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

interface Failure { name: string; message: string }

/** The part of Web Bluetooth that web/ble.ts uses, done by the app. One bridge at a time. */
export function appBluetooth(app: Native) {
  let next = 0;
  let service = '';
  const waiting = new Map<number, { resolve(value: string): void; reject(error: Error): void }>();
  const characteristics = new Map<string, EventTarget & { value?: DataView }>();
  const device = Object.assign(new EventTarget(), { name: undefined as string | undefined });

  const call = (op: string, more: Record<string, string> = {}) => new Promise<string>((resolve, reject) => {
    const id = ++next;
    waiting.set(id, { resolve, reject });
    app.ble(JSON.stringify({ id, op, ...more }));
  });
  const failAll = (why: string) => {
    for (const { reject } of waiting.values()) reject(new Error(why));
    waiting.clear();
  };

  // Called by the app.
  Object.assign(globalThis, { chargerApp: {
    done(id: number, error: Failure | null, value = '') {
      const call = waiting.get(id);
      waiting.delete(id);
      if (error) call?.reject(Object.assign(new Error(error.message), { name: error.name }));
      else call?.resolve(value);
    },
    value(uuid: string, data: string) {
      const c = characteristics.get(uuid);
      if (!c) return;
      c.value = new DataView(fromBase64(data).buffer);
      c.dispatchEvent(new Event('characteristicvaluechanged'));
    },
    disconnected() {
      gatt.connected = false;
      failAll('The Bluetooth link ended');
      device.dispatchEvent(new Event('gattserverdisconnected'));
    },
  } });

  const characteristic = (uuid: string) => {
    let c = characteristics.get(uuid);
    if (!c) {
      c = Object.assign(new EventTarget(), {
        startNotifications: async () => { await call('notify', { service, uuid }); },
        writeValueWithResponse: async (data: Uint8Array) => { await call('write', { service, uuid, data: toBase64(data) }); },
      });
      characteristics.set(uuid, c);
    }
    return c as EventTarget & { value?: DataView; startNotifications(): Promise<void>; writeValueWithResponse(data: Uint8Array): Promise<void> };
  };

  const gatt = {
    connected: false,
    async connect() {
      await call('connect');
      gatt.connected = true;
      return { getPrimaryService: async (uuid: string) => { service = uuid; return { getCharacteristic: async (id: string) => characteristic(id) }; } };
    },
    disconnect() {
      gatt.connected = false;
      failAll('The connection to the bridge ended');
      app.ble(JSON.stringify({ id: ++next, op: 'disconnect' }));
    },
  };

  return {
    async requestDevice(options: { filters: { services: string[] }[] }) {
      failAll('Another connection was started');
      characteristics.clear();
      device.name = (await call('choose', { service: options.filters[0]!.services[0]! })) || undefined;
      return Object.assign(device, { gatt });
    },
  };
}
