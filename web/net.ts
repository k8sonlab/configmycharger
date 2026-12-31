// The charger on an ESP32 bridge on the same network: the same reports as over USB, carried by a WebSocket to the
// bridge (esp32/main/api.c), which passes them on. The password and the reports go to that address and nowhere else.
//
// From a page served over https, Chrome and Edge allow ws:// only to an address of the own network, after asking.

import { REPORT_SIZE } from '../src/core/usb.ts';
import type { OpenLink } from './hid.ts';

const PATH = '/api/hid';
const SIGN_IN_MS = 60_000; // the browser may first ask whether the page may reach the network

/** The address as typed, as a host with an optional port. Throws for one that is not on the own network. */
export function bridgeHost(typed: string): string {
  const host = typed.trim().toLowerCase().replace(/^(https?|wss?):\/\//, '').replace(/\/.*$/, '');
  const [, name = '', port] = /^([^:]+)(?::(\d{1,5}))?$/.exec(host) ?? [];
  // No leading zeros: the browser reads 010.0.0.1 as octal, which is 8.0.0.1.
  const octet = '(0|[1-9]\\d{0,2})';
  const ip = new RegExp(`^${octet}\\.${octet}\\.${octet}\\.${octet}$`).exec(name)?.slice(1).map(Number);
  const local = ip
    ? ip.every((n) => n <= 255) && (ip[0] === 10 || ip[0] === 127 || (ip[0] === 192 && ip[1] === 168) || (ip[0] === 172 && ip[1]! >= 16 && ip[1]! <= 31) || (ip[0] === 169 && ip[1] === 254))
    : name === 'localhost' || /^[a-z0-9-]+(\.[a-z0-9-]+)*\.local$/.test(name);
  if (!local || Number(port ?? 80) > 65535) throw new Error('Give the bridge\u2019s IP address on your own network, such as 192.168.1.50');
  return host;
}

/** Signs in to the bridge. `gone` runs when the connection ends afterwards, with what the bridge said about it. */
export function openBridge(address: string, user: string, password: string, gone: (why: string) => void): Promise<OpenLink> {
  const host = bridgeHost(address);
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://${host}${PATH}`);
    socket.binaryType = 'arraybuffer';
    let signedIn = false;
    let closed = false; // by the page itself
    let said = ''; // why the bridge ends the connection
    let sequence = 0; // of the request under way, so that a late answer to an earlier one is not taken for it
    let reports: (Uint8Array | null)[] = []; // null: the bridge has no answer
    let wake: (() => void) | null = null;
    const giveUp = setTimeout(() => socket.close(), SIGN_IN_MS);

    socket.onopen = () => socket.send(`${user}:${password}`);
    socket.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) => {
      if (typeof data === 'string') {
        if (signedIn || data !== 'ok') { said = data; return; }
        signedIn = true;
        clearTimeout(giveUp);
        resolve(link);
        return;
      }
      const bytes = new Uint8Array(data);
      if (bytes.length < 2 || (bytes[0]! | (bytes[1]! << 8)) !== sequence) return;
      reports.push(bytes.length === 2 + REPORT_SIZE ? bytes.slice(2) : null);
      wake?.();
    };
    socket.onclose = () => {
      clearTimeout(giveUp);
      wake?.();
      if (!signedIn) {
        reject(new Error(said || `No bridge answered at ${host}. Check the address, that website control over network is on, that you are on the same network, and that the browser may reach it (Chrome or Edge ask once)`));
      } else if (!closed) gone(said);
    };

    const link: OpenLink = {
      async send(report) {
        if (socket.readyState !== WebSocket.OPEN) throw new Error('The connection to the bridge ended');
        sequence = (sequence + 1) & 0xffff;
        const message = new Uint8Array(2 + report.length);
        message.set([sequence & 0xff, sequence >> 8]);
        message.set(report, 2);
        socket.send(message);
      },
      async receive(timeoutMs) {
        if (!reports.length && socket.readyState === WebSocket.OPEN) {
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
        socket.close();
      },
    };
  });
}
