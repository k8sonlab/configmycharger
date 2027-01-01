# Junsi iCharger Backup Editor

> **Beta.** On one DX8 (firmware 1.19), files made by this tool have been restored and checked for cell voltages,
> capacity, currents and the two discharge switches. No restored file has been confirmed on a DX12, DX6 or Duo. The
> tool is worked out from backups of the DX8 (1.19), DX12 (1.19), 406 Duo (2.18 and 2.19) and 4010 Duo (2.19). Keep
> your original backup, check every value on the charger before you connect a battery, and
> [report back](https://github.com/k8sonlab/configmycharger/issues) what worked and what did not.

Unofficial web editor and command line tool for the Junsi iCharger: it edits the battery memories in a `.bak`
backup, and talks to a DX8, DX12 or S6 over USB. Not affiliated with Junsi. The file formats and much of the USB
interface were reverse-engineered, so treat this as beta software.

**Supported:** DX8, DX12 and S6. On an S6, reading the memories over USB was tried on a real one; restoring an edited file and writing over USB were not.

**Under testing:** DX6, 406 Duo and 4010 Duo. They can be edited, but no edited DX6 or Duo file has been restored on a charger yet. No DX6 backup has been seen at all: its file is assumed to be laid out like the DX8's. No DX6 has been connected over USB: its device ID is a guess, and writing to it is untried. Memories can also be copied between all of these chargers, in any direction ("Convert to" in the editor, or `node src/cli.ts convert from.bak into.bak out.bak`).

**Planned:** 456 Duo, 458 Duo, 4512 Duo and X6. Each needs a backup from that charger to work from.

**After restoring an edited file, check battery type, cells, voltages and currents on the charger's
screen before connecting a battery.** Only part of a DX8 file made by this tool has been checked this way, and no file on any other charger.

## Web editor
Online at <https://configmycharger.app>. The **Help** link on the page explains how to make and restore a
backup, how to use USB, and what to do when something fails (`web/help.html`).

No backup at hand? "Demo with a DX8 file" opens a blank DX8 (the built-in memories and default settings) to look
around in. It cannot be saved as a `.bak`.

Open a `.bak`, edit memories in forms that follow the charger's menus, drag them into another order, add new ones from
a built-in template or an existing memory, change a DX8 memory's battery type (other settings are kept, cell
voltages become the new type's defaults; not to or from Power), change the DX8's charger setup (temperature, fans, output
power, input limits, anti-spark, USB PD, language, beep tones and LCD screen), review every
change, and download a new file. "Export JSON" saves all memories and the
DX8 charger setup with the charger model, editor version and a format version (raw record bytes optional), and "Import JSON"
applies your edits to the open `.bak`, with the same range checks and review. Everything runs in the browser: the file is never uploaded. The published
page counts visits with GoatCounter, by an image and without its script: the view opened, the charger model and the
referring site (`web/count.ts`). Its security policy allows nothing else to be contacted. Files with an unknown header open view-only.

```
npm install
npm run dev      # local development
npm run build    # static site in dist/, can be served from any web host
```

## USB (DX8, DX12 and S6)
| Model | Over USB |
|---|---|
| DX8 and DX12, firmware 1.19 or newer | read and write |
| S6, firmware 2.13 or newer | read, write and stop (reading and stop tried on a real one) |
| DX6, firmware 1.19 or newer | read, write and stop (under testing, none connected yet) |
| S6 2.13 and DX6 1.19 only | start (untried) |
| DX8, DX12, S6 and DX6, older firmware | read only |
| All others | not yet |

Use Chrome or Edge on a computer. "Connect to a USB charger" first reads only the live values of each channel, so it
is safe while the charger is in use. "Read the memories" then reads the memories and the charger setup. That selects
each memory on the charger for a moment, so leave its screen and buttons alone until it is done. It needs both
channels ready, except with the firmware listed above as read and write, where it can be done while a channel runs (tried on a DX8 only). "Save USB
backup" stores what was read; it opens again in the editor, but it is not a `.bak` and cannot be restored yet.

Newer firmware is taken to only fix things, so it is accepted like the tried one, and the page says it is newer.
Starting a channel stays limited to firmware 1.19.

With the firmware listed above as read and write you can also:

- add memories, edit your own, move them in the list or delete your own ("Review and write"). The page offers a USB
  backup before the first write, refuses while a channel is in use or when the memory was changed on the charger in
  the meantime, and reads every memory back to compare it. "Undo last write" puts the old version back while the page
  stays open. Built-in memories cannot be edited.
- write the charger setup, for the settings the editor knows.
- start a charge, storage or discharge with a lithium memory, stop a channel, clear its results and answer the
  charger's questions, on the Live tab.

Tried on a charger: writing memories on a DX8 and DX12; writing one setup value on each; moving a memory on a DX12;
and starting and stopping with 1S LiPos on both. Not tried: moving memories on a DX8, packs of more than one cell or
with a balance lead, other lithium types, and reading memories during a charge on a DX12, DX6 or S6. How it works:
`docs/usb.md`.

## MQTT
To follow a charger from home automation or monitoring, an [ESP32-S3 board](esp32/README.md) or a
[Docker container on Linux](bridge-linux/README.md) reads it over USB and publishes to your MQTT server.
Through the ESP32 bridge the editor can also use the charger [over your network](esp32/README.md#website-control-over-network) or, without one, [over Bluetooth](esp32/README.md#bluetooth).

## Releases
Merging a pull request into `main` releases according to its title:

| Title starts with | Release | Example        |
|-------------------|---------|----------------|
| `fix:`            | fix     | 0.1.0 -> 0.1.1 |
| `feat:`           | minor   | 0.1.1 -> 0.2.0 |
| anything else     | none    |                |

A release includes everything on `main`, also earlier merges that released nothing. If a `feat:` is
among them, it is a minor release even when the merge that started it was a `fix:`. To release without
a merge, open Actions > Release > "Run workflow", keep the branch on `main` and pick `fix` or `minor`.

The workflow runs all checks, tags that commit of `main`, creates a GitHub release with the static
site as a zip, and publishes the same build to GitHub Pages. The first release counts from the version in
`package.json`; after that the version follows the latest release tag, so no file needs editing.
Pushing a tag by hand releases nothing.

Picking another branch makes a test release such as `0.1.1-test-1a2b3c4` (the short commit), marked
as a pre-release. It does not change the published page.

GitHub Pages needs one setting first: in Settings > Pages set the source to "GitHub Actions".

## Command line
Needs Node.js >= 22.18 and no installed packages.
```
node src/cli.ts show   private/orig.bak
node src/cli.ts set    private/orig.bak private/edited.bak 13 charge_current_A=8.8 charge_mode=fast name=MyPack
node src/cli.ts move   private/orig.bak private/moved.bak 13 0     # show memory 13 first in the list
node src/cli.ts copy   private/orig.bak private/added.bak 0 MyNewPack   # new memory from memory 0
node src/cli.ts export private/orig.bak memories.json          # or .csv; --raw adds the record bytes to JSON
node src/cli.ts import private/orig.bak memories.json private/edited.bak
node src/cli.ts convert from.bak into.bak out.bak             # copy your memories to another charger's backup
node src/cli.ts diff   private/orig.bak private/edited.bak
```
- Output always goes to a new file. An existing one is only replaced with `--force`.
- Only cells you changed are applied; every other byte is copied through untouched.
- Values are range-checked. Choices accept their name or number. Field keys: `docs/fields.csv`.
- A memory name starting with `=`, `+`, `-` or `@` has a `'` before it in the CSV, so a spreadsheet does not run it as a formula. Import takes it off.

## Adding a setting
Add one entry to `src/core/fields.ts`. The CLI, JSON, CSV and web form pick it up (the web editor offers JSON, not CSV). Then run
`npm run docs:fields` and add a test. What is known and unknown: `docs/format.md`, `docs/unknowns.md`.

## Development
```
npm test
npm run typecheck
npm run test:site
```
`test:site` builds the site and tries it in Chromium: every page, the editor, and USB with a fake charger.
The first time, get the browser with `npx playwright install chromium`.

Tests use synthetic data. To also run the real-file round trip, put a backup at `private/DX8_SAVE1.bak`
(git-ignored; never commit real backups).

```
src/core/   parser, field and charger tables, JSON, CSV, review checks, USB protocol (no Node APIs)
src/cli.ts  command line
web/        web site: editor, guide, manual and other pages (plain TypeScript, built with Vite)
site-tests/ browser tests of the built site
docs/       file format notes, USB protocol, field map and open questions
```

## License
Copyright (C) 2026 V. Aretakis. Licensed under the GNU Affero General Public License, version 3 only
(AGPL-3.0-only), see `LICENSE`. The charger manual in this repository belongs to Junsi and is not covered.
