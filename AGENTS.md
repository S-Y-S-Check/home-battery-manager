# AGENTS.md

A short guide for AI assistants, and for people, who help with this repository or answer questions about the app.

## What the app is

Home Battery Manager (app id `nl.syscheck.ems`) is a Homey app, written in TypeScript on Apps SDK 3, that plans per quarter
of an hour what a Sunpura home battery should do on dynamic electricity prices, and in its Live mode steers the battery over
the local network. It started as a fork of [AECC Battery](https://github.com/StekkerDeal/aecc-battery-homey): the battery
connection, the battery and PV input drivers, pairing and the battery's flow cards come from there. It is developed and
tested on one Sunpura S2400 and is aimed at Dutch energy contracts.

## Answering questions about the app

- The user documentation is [README.md](README.md) (English) and [README.nl.md](README.nl.md) (Dutch). Start there:
  devices, capabilities, flow cards, limits and troubleshooting are in tables.
- The in-app explanations are the texts of the Help tab: `locales/en.json` and `locales/nl.json`, under `settings.help`.
  Search these files by key or phrase; they are large.
- Do not state a feature, flow card, capability, setting or supported device that you have not found in the code or in the
  texts above. If something is not there, say that it is not there.
- Be exact about what is tested: one S2400, without Slaves. Other models are untested, other brands are not supported.
  `lib/ems/battery-support.ts` is the one place that says so; the pairing, the page, the diagnostics and a test on the README
  tables all follow it. A model becomes "tested" only after it was measured on a real battery, in Live as well.
- The app steers real, grid-connected hardware. When a question touches power limits, wiring or fuse groups, point to the
  Disclaimer in the README; do not advise raising limits.

## Repository map

| Path                                              | What it holds                                                                                                                              |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `.homeycompose/app.json`                          | The source of the app manifest. `app.json` in the root is generated from it                                                                |
| `.homeycompose/flow/`                             | The flow cards of the app: `triggers/`, `conditions/`, `actions/`, one file per card                                                       |
| `.homeycompose/capabilities/`                     | The app's own capabilities (`battery_*`, `p1_*`, `plug_on`)                                                                                |
| `drivers/battery`, `drivers/pv`                   | The battery and its PV input. `driver.compose.json` lists capabilities; `driver.flow.compose.json` the battery's flow cards                |
| `drivers/plug`, `drivers/p1meter`                 | The Smart Socket (read through its battery, or directly by choice) and the P1 meter (read from its own web page, read only)                |
| `lib/protocol`, `lib/transport`, `lib/session.ts` | The local protocol of the battery: frames, registers, control, the one TCP session                                                         |
| `lib/ems`                                         | Planning, strategies, steering (`exec.ts`, `steer.ts`, `live.ts`), the guards (`guard.ts`, `group-guard.ts`, `protect.ts`), battery models |
| `lib/recorder`, `lib/db`                          | The app's own database: recording per minute, summaries, the import from Homey Insights, the CSV export                                    |
| `lib/backup`                                      | The back-up: making, checking and putting together, in small parts beside the app (`service.ts`), and the change at a start                |
| `lib/solar`                                       | The solar forecast and the weather (Open-Meteo)                                                                                            |
| `lib/p1meter`                                     | Reading and interpreting the P1 meter                                                                                                      |
| `lib/plug-direct`                                 | The Smart Socket over the home network: reading, and switching for its own button only. Nothing else in the app may switch a plug          |
| `lib/http-client.ts`                              | GET over HTTP and HTTPS for the Homey Web API, the P1 meter and Open-Meteo. Use it instead of `fetch`, which costs memory                  |
| `lib/diag`, `lib/diagnostics.ts`                  | Read-only diagnostics and the diagnostics export, with serial numbers and addresses removed                                                |
| `lib/homey`, `lib/webapi`, `lib/roles`            | The glue to Homey: device settings, flow registration, reading other devices, which device has which role                                  |
| `lib/view`, `lib/widgets`, `widgets/`             | Calculations for the page and the nine dashboard widgets                                                                                   |
| `settings/`                                       | The settings page (`index.html`, very large: search it, not read it whole); `scripts/copy-report.cjs` copies the other files into it       |
| `app.ts`, `api.ts`                                | The app's start and the endpoints the settings page and widgets call                                                                       |
| `locales/en.json`, `locales/nl.json`              | Every text the user sees, in English and Dutch                                                                                             |
| `README.txt`, `README.nl.txt`                     | The texts for the Homey App Store; `test/assets` holds rules for them                                                                      |
| `docs/protocol.md`, `docs/development.md`         | How to work on the app; notes on the protocol, partly the text of AECC Battery                                                             |
| `test/`, and `*.test.ts` next to the code         | Tests (Vitest). `test/sim` is the battery simulator; `test/fixtures` are recorded cases                                                    |

## Running the checks

```
npm install
npm run format:check
npm run lint
npm run typecheck
npm test
npm run coverage
npm run compose
npm run validate
```

`npm run compose` (`homey app build`) regenerates `app.json`; `npm run validate` checks the app at publish level. Both need
the Homey CLI. `npm run format` rewrites files with Prettier. `npm run dev` is refused on purpose.

## House rules

- **`app.json` is generated.** Never edit it by hand. Change the files under `.homeycompose/` and the `*.compose.json`
  files of the drivers, then run `npm run compose`.
- **Two languages, equal keys.** Every text the user sees goes in both `locales/en.json` and `locales/nl.json`, under the
  same key. Plain words, no promises of savings.
- **No native modules.** The app has to run on every Homey with local apps, so only pure JavaScript dependencies.
- **Never run the app against a real battery from a tool.** No `homey app run` or `homey app install`, no connection to a
  battery's address, no script that writes registers. Tests run against the simulator in `test/sim` only. Installing and
  trying on hardware is for the person who owns that hardware.
- **One local connection per battery.** The battery serves one local client at a time. The PV input and the Smart Socket
  share the session of their battery; nothing may open a second connection.
- **Steering changes need tests against the simulator.** Any change to code that writes to the battery, or decides what
  is written, comes with tests that include slow, lost and late answers.
- **Everything but the battery is read only.** The app never writes to another Homey device. The one exception is the
  on/off button of a Smart Socket that is read directly: off by default, and used only by a person or their own flow. The
  plan and the guards never switch a plug.
- **No secrets or private data.** No serial numbers, IP addresses, WiFi details or names of people in code, tests, logs or
  documentation. The battery's WiFi settings are never read. One exception, at the maker's own wish: his first name and his
  website in the help chapter "Why this app exists" (`settings.maker`); `test/settings/maker-page.test.ts` keeps it to that.
- **Leave versions to the maintainer.** No changes to version numbers, tags or the changelog. See
  [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

Source-available, not open source: PolyForm Noncommercial 1.0.0 for the parts written for this app, MIT for the parts from
AECC Battery 1.2.4. The full texts and which part is which are in [LICENSE](LICENSE).

## Reporting issues

Open an issue at <https://github.com/S-Y-S-Check/home-battery-manager/issues> with the Homey firmware version, the app
version, the brand and model of the battery, what happened, and a diagnostics export (settings page, Help, System, card
Batteries, **Export**). Serial numbers, ids and the IP address are already removed from that export.
