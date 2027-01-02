// A trial of web push: this browser's push address, and a new key to sign what is sent to it, as one code that the
// person copies to their own bridge. Nothing is sent from here.

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const get = byId<HTMLButtonElement>('get'), copy = byId<HTMLButtonElement>('copy'), code = byId<HTMLTextAreaElement>('code');
const say = (text: string) => { byId('say').textContent = text; };

const base64url = (data: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(data))).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');

async function alertCode(): Promise<string> {
  if (await Notification.requestPermission() !== 'granted') throw new Error('Notifications are not allowed for this site.');
  // "ready" never settles when the worker could not be installed.
  const registration = await Promise.race([navigator.serviceWorker.ready, new Promise<never>((_, reject) =>
    setTimeout(reject, 15_000, new Error('The app is not ready yet. Reload the page and try again.')))]);
  const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const publicKey = new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey));
  const { d } = await crypto.subtle.exportKey('jwk', keys.privateKey);
  // A browser holds one address per key, so an earlier trial's one goes first.
  await (await registration.pushManager.getSubscription())?.unsubscribe();
  const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey });
  const { endpoint, keys: theirs } = subscription.toJSON();
  return JSON.stringify({ e: endpoint, p: theirs!['p256dh'], a: theirs!['auth'], k: d, x: base64url(publicKey) });
}

get.addEventListener('click', async () => {
  get.disabled = true;
  // The earlier code stops working once a new address is asked for.
  code.value = '';
  code.hidden = copy.hidden = byId('label').hidden = true;
  say('Asking for an address\u2026');
  try {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) throw new Error('This browser cannot receive alerts while closed.');
    code.value = await alertCode();
    code.hidden = copy.hidden = byId('label').hidden = false;
    say('Ready. A new code replaces the one before it.');
  } catch (error) {
    say(error instanceof Error ? error.message : String(error));
  }
  get.disabled = false;
});

copy.addEventListener('click', () => navigator.clipboard.writeText(code.value).then(
  () => say('Copied.'),
  () => { code.select(); say('Copy the selected text by hand.'); },
));
