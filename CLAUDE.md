# iCharger backup editor — project brief for Claude Code

Unofficial, reverse-engineered tool for Junsi iCharger backup files (`.bak`; DX8, DX12, DX6 and S6, experimental 406 Duo and 4010 Duo):
inspect, export battery memories to JSON or CSV, edit, convert between chargers, re-import into a NEW `.bak`, and diff two backups.
A browser editor in `web/` uses the same core and also talks to a DX8, DX12, DX6 or S6 over USB (WebHID). It is published to GitHub Pages; CI and release workflows are included. The web editor has no container or Helm chart (removed on purpose).

## Ground rules
- `src/core/` must stay free of Node-only APIs (no `fs`, no `process`) so the GUI can reuse it unchanged. File access belongs in `src/cli.ts`.
- The field map is data: `src/core/fields.ts`. New findings go there first; the CLI, JSON, CSV and web forms are generated from it. Run `npm run docs:fields` afterwards (CI checks that `docs/fields.csv` matches).
- USB writes go only through `mayWrite()` in `src/core/usb.ts`, and a model or firmware is added under `usb` only after trying it on a real one (`docs/usb.md`).
- `web/help.html` is the Help page, with tabs for the manual, using the Manage page, the bridge and the web app. Update it, and the Beta notice in `web/manage.html`, when behaviour or what was tried changes.
- The web editor must never send files, memories, settings or serial numbers anywhere, except over a connection the person makes to their own ESP32 bridge, on their network (`web/net.ts`) or over Bluetooth (`web/ble.ts`). The only other thing sent is the visit count (`web/count.ts`: view, charger model, referring site). It must refuse to save if bytes outside known settings changed (`src/core/review.ts`).
- Charger models are data too: `src/core/chargers.ts`. A new model or firmware is a new profile, not new code.
- Byte-identical round trip is the invariant. Never rewrite bytes the tool does not understand.
- Never write over the input file. Writers produce a new file.
- Never commit real backups (`*.bak`, `private/`). They hold a serial-like string and the owner's memory names. Tests use synthetic data from `tests/helpers.ts`; the real-file test auto-skips unless `private/DX8_SAVE1.bak` exists.
- The one exception is `web/defaults/`: a defaults backup for trying the editor, with the header after the identifying bytes zeroed and everything past the record count erased (deleted memories stay there). Clean any new one the same way. It is never saved as `.bak`.
- Safety-relevant fields (currents, voltages, cell count) are range-checked on write. Fields with `confidence: low` are read-only until verified on the real charger.
- The site installs as an app and opens offline (`scripts/sw.js`, manifest in `scripts/pwa.ts`, both written by the build). Online it takes everything from the network, and it never reloads an open page: a reload could lose edits or drop a charger.
- Zero runtime dependencies. Requires Node >= 22.18 (runs `.ts` directly via type stripping). Tests use `node:test`.

- `esp32/` is ESP32-S3 firmware that publishes what it reads over USB to MQTT. Its setting tables are generated from `src/core` (`npm run esp32:fields`). On its own it writes the memory selection, and for the MQTT commands stop and clear (off by default) the channel selection, the order lock and the stop order; never a start or a setting. Its capture for unknown models (`core/capture.c`) writes the same file as `src/core/capture.ts`; keep the two in step, a test compares them. With website control on (over the network or Bluetooth, each off by default; `main/remote.c`), it passes the web editor's USB reports to the charger, starts and writes included: only to the addresses `mayWrite()` allows (`chg_relay()`, keep the two in step).
- `android/` is the Android app: the site in a web view, plus what a web view lacks, through `web/app.ts`: Bluetooth to the bridge, alerts with the screen off, saving to Downloads. Only the site's own pages may be shown in it. It asks the site for a newer version of itself and sends nothing. Its signing key is never committed (`android/README.md`).
- `bridge-linux/` ("Bridge My Charger for Linux") is the same bridge as a Linux program in Docker (the owner asked for it): it compiles `esp32/main/core` unchanged, so topics and messages stay the same for both. `tests/bridge-linux.test.ts` needs gcc, libmosquitto-dev and mosquitto, and is skipped without them.

## Commands
- `npm test` — run tests
- `npm run test:site` — build the site and test it in Chromium (`site-tests/`); Playwright is a dev dependency
- `npm run typecheck` — needs `npm install` first (typescript, @types/node)
- `npm run dev` / `npm run build` — web editor
- `node src/cli.ts show|export|import|set|move|diff ...` (see README)
- Release: merging a PR into `main` titled `fix:` releases a fix, `feat:` a minor, anything else nothing. By hand: Actions > Release > "Run workflow" on `main`. A release publishes the Pages site.
- ESP32 releases are separate (`esp32-release.yml`): raise `PROJECT_VER` in `esp32/CMakeLists.txt` and merging to `main` publishes `esp32-v<version>` and publishes the site again (`pages.yml`), so its download buttons (`%ESP32%` in `web/*.html`) point to it.

## Current knowledge
See `docs/format.md`. Confidence levels: high = confirmed by memory names / manual defaults, medium = inferred from other memories, low = guess.

## Next steps
1. Restore tests still wanted (owner): a DX12 and a Duo file, the DX8 charger setup, and the NiZn, Pb, NiMH, NiCd and Power settings. A DX8 restore of edited voltages, capacity, currents and discharge switches worked.
2. Single-change diffs still wanted: regen channel join, Pb charge mode, Balance Only settings.
3. USB still untried: moving memories on a DX8, packs of more than one cell or with a balance lead, reading memories during a charge on a DX12.
4. The selected input source is not located, in the file or over USB.
5. DX12 is supported (owner's call) from one backup and its manual; no written file has been restored on one yet. DX6 is listed as supported (owner's call) with a worked-out header, a guessed USB ID and no backup or charger seen; check both against a real DX6 file. The Convert dropdown (`web/main.ts`) lists every charger except the one the file is from. A converter should start from a real backup of the target charger and copy only known settings into it, checked against that charger's limits; never carry over the header or global settings.
