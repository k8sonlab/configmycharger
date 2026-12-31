// What makes the built site installable as an app and usable offline: the web app manifest and the service worker.

import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

export const manifest = (name: string) => JSON.stringify({
  id: './',
  name,
  short_name: name.length > 12 ? 'My Charger' : name,
  description: 'Edit the battery memories of a Junsi iCharger, from a backup file or over USB. Works offline.',
  start_url: './manage.html',
  scope: './',
  display: 'standalone',
  background_color: '#eef1f3',
  theme_color: '#0b6e7f',
  icons: [
    { src: './icons/icon-192.png', sizes: '192x192', type: 'image/png' },
    { src: './icons/icon-512.png', sizes: '512x512', type: 'image/png' },
    { src: './icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
  ],
}, null, 2);

/** Writes sw.js into a finished build, naming every file in it. A change in any file makes a new version. */
export function writeServiceWorker(dist: string): void {
  const files = readdirSync(dist, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dist, join(entry.parentPath, entry.name)).split(sep).join('/'))
    .filter((file) => file !== 'sw.js')
    .sort();
  const source = readFileSync(new URL('./sw.js', import.meta.url), 'utf8');
  const hash = createHash('sha256').update(source);
  for (const file of files) hash.update(file).update(readFileSync(join(dist, file)));
  writeFileSync(join(dist, 'sw.js'), source
    .replace('__VERSION__', hash.digest('hex').slice(0, 16))
    .replace('__FILES__', () => JSON.stringify(['./', ...files.map((file) => `./${file}`)])));
}
