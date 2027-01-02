// Alerts on this device for a charge that finished or failed, and for a lost connection: a sound, a vibration and a
// notification. They come from the open page, so they need it running: nothing is pushed from a server. Kept apart
// from the connection code, and nothing here sends anything anywhere. In the Android app (web/app.ts) the app shows
// them, and keeps the page running with the screen off.

import { native } from './app.ts';

const ALERTS = 'alerts';
const AWAKE = 'awake';

const stored = (key: string) => { try { return localStorage.getItem(key) === '1'; } catch { return false; } };
const store = (key: string, on: boolean) => { try { localStorage.setItem(key, on ? '1' : '0'); } catch { /* no storage: until reload */ } };

// In the app, alerts are what it is for, so they are on until switched off.
const unset = () => { try { return localStorage.getItem(ALERTS) === null; } catch { return true; } };
let on = stored(ALERTS) || (!!native && unset());
let awake = stored(AWAKE);

/** While alerts are wanted, the charger is also read when the Live tab is not on screen. */
export const alertsOn = () => on;

// ---------- sound ----------
let audio: AudioContext | null = null;

/** A browser lets a page sound only after a click, so this is called from the clicks that lead to an alert. */
export function primeAlerts(): void {
  if (!on || native || !('AudioContext' in window)) return;
  audio ??= new AudioContext();
  void audio.resume().catch(() => {});
}

function beep(times: number, hz: number): void {
  if (!audio) return;
  void audio.resume().catch(() => {});
  for (let i = 0; i < times; i++) {
    const at = audio.currentTime + i * 0.35;
    const tone = audio.createOscillator();
    const volume = audio.createGain();
    tone.frequency.value = hz;
    volume.gain.setValueAtTime(0.3, at);
    volume.gain.exponentialRampToValueAtTime(0.001, at + 0.3);
    tone.connect(volume).connect(audio.destination);
    tone.start(at);
    tone.stop(at + 0.3);
  }
}

// ---------- the alert ----------
export type AlertKind = 'finished' | 'error' | 'lost';
const SIGNALS: Readonly<Record<AlertKind, { times: number; hz: number; vibrate: number[] }>> = {
  finished: { times: 2, hz: 880, vibrate: [200, 100, 200] },
  error: { times: 5, hz: 440, vibrate: [500, 150, 500, 150, 500] },
  lost: { times: 3, hz: 330, vibrate: [500, 200, 500] },
};

const WINDOW = Math.random().toString(36).slice(2); // so that two windows do not replace each other's alerts
const WORKER_MS = 10_000; // a first visit's worker is still being set up
const ANSWER_MS = 1000;

const within = <T>(ms: number, promise: Promise<T>) => Promise.race([promise, new Promise<undefined>((resolve) => setTimeout(resolve, ms, undefined))]);

/** The id the worker knows this window by, for a tap. None from a worker of an earlier release. */
const windowId = (worker: ServiceWorker) => within(ANSWER_MS, new Promise<string>((resolve) => {
  const channel = new MessageChannel();
  channel.port1.onmessage = ({ data }: MessageEvent<string>) => resolve(data);
  worker.postMessage('who', [channel.port2]);
}));

// The installed app on Android shows notifications only through the service worker's registration.
async function show(title: string, body: string, tag: string): Promise<void> {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  const options = { body, tag: `${WINDOW} ${tag}`, renotify: true, icon: './icons/icon-192.png' };
  const workers = navigator.serviceWorker;
  let registration = await workers?.getRegistration().catch(() => undefined); // refused where blocked
  if (registration && !registration.active) registration = await within(WORKER_MS, workers.ready);
  const from = registration?.active ? await windowId(registration.active) : undefined;
  if (!on) return; // switched off while waiting
  if (registration?.active) await registration.showNotification(title, { ...options, data: from });
  else new Notification(title, options);
}

/** Does nothing while alerts are off. `tag`: a new alert with the same one takes the old one's place. */
export function alertPerson(kind: AlertKind, title: string, body: string, tag: string): void {
  if (!on) return;
  if (native) return native.alert(kind, title, body, tag); // with the sound and vibration set in Android
  const signal = SIGNALS[kind];
  beep(signal.times, signal.hz);
  navigator.vibrate?.(signal.vibrate);
  void show(title, body, tag).catch(() => {}); // the sound and the vibration stay
}

// ---------- the screen ----------
interface Lock { release(): Promise<void>; released: boolean }
const wakeLock = (navigator as unknown as { wakeLock?: { request(type: 'screen'): Promise<Lock> } }).wakeLock;
let lock: Lock | null = null;
let connected = false;
let watched = false; // what the app was last told
/** In the app: whether it has to keep running with the screen off. */
function watch(): void {
  if (watched !== (on && connected)) native?.watch(watched = on && connected);
}
let asking = false;
let again = false; // something changed while the browser was being asked

async function screen(): Promise<void> {
  if (!wakeLock) return;
  if (asking) { again = true; return; }
  asking = true;
  do {
    again = false;
    const wanted = awake && connected && !document.hidden;
    try {
      if (wanted && (!lock || lock.released)) lock = await wakeLock.request('screen');
      else if (!wanted && lock) { const old = lock; lock = null; await old.release(); }
    } catch { /* refused, as with a low battery */ }
  } while (again);
  asking = false;
}

/** The screen is kept on only while a charger is connected. */
export function keepScreen(isConnected: boolean): void {
  connected = isConnected;
  watch();
  void screen();
}
// The browser lets go of the lock when the page is hidden.
document.addEventListener('visibilitychange', () => void screen());

// ---------- the switches ----------
type Make = <K extends keyof HTMLElementTagNameMap>(tag: K, props?: Record<string, unknown>, ...children: (Node | string | false)[]) => HTMLElementTagNameMap[K];

let sayAgain = () => {};
/** The app calls this when what it may show has changed. */
Object.assign(globalThis, { chargerAlertsChanged: () => sayAgain() });

export function alertSwitches(el: Make): HTMLElement {
  const blocked = el('p', { class: 'hint bad', role: 'status', id: 'alerts-blocked' });
  const say = () => {
    blocked.textContent = !on ? ''
      : native ? (native.notifies() ? '' : 'Notifications are off for this app, so no alert reaches you. Allow them in Android\u2019s settings for the app.')
      : !('Notification' in window) ? 'This browser shows no notifications, so an alert only sounds and vibrates where it can.'
      : Notification.permission === 'denied' ? 'Notifications are blocked for this site, so an alert only sounds and vibrates. Allow them in the browser\u2019s settings for this site.' : '';
    blocked.hidden = !blocked.textContent;
  };
  const alerts = el('input', { type: 'checkbox', id: 'alerts-on', checked: on });
  alerts.addEventListener('change', async () => {
    store(ALERTS, on = alerts.checked);
    say();
    watch();
    if (!on) return;
    primeAlerts();
    if ('Notification' in window && Notification.permission === 'default') await Notification.requestPermission();
    say();
    // Shows at once what an alert is like, and whether this device lets it through. The app says on the page when its
    // notifications are off, so it sends no such test.
    if (!native) alertPerson('finished', 'Alerts are on', 'This is how an alert looks and sounds.', 'alerts-on');
  });
  const stay = el('input', { type: 'checkbox', id: 'awake-on', checked: awake });
  stay.addEventListener('change', () => { store(AWAKE, awake = stay.checked); void screen(); });
  say();
  // The app asks about notifications in a window of its own, and they can be changed in Android's settings.
  if (native) sayAgain = say;
  return el('div', { class: 'alerts' },
    el('label', { class: 'graph-on', for: alerts.id }, alerts, 'Alert me on this device'),
    !!wakeLock && el('label', { class: 'graph-on', for: stay.id }, stay, 'Keep the screen on'),
    el('p', { class: 'hint' }, native
      ? 'Alerts for a finished program, a charger error and a lost connection, also with the screen off or another app in front, while connected. There are none once the app is swiped away. Do not rely on them for safety.'
      : 'Alerts for a finished program, a charger error and a lost connection, while this page is open on screen. With the screen off or another app in front they may come late or not at all, and there are none once the page is closed. Do not rely on them for safety.'),
    blocked);
}
